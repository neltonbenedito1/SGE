package com.sysedu.sge.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant

data class SyncState(
    val running: Boolean = false,
    val lastSyncMs: Long = 0L,
    val pending: Int = 0,
    val error: String? = null,
    val offline: Boolean = false,
    val authExpired: Boolean = false,
    val subscriptionExpired: Boolean = false,
)

private enum class Status { OK, AUTH, OFFLINE, SUBSCRIPTION, ERROR }

/**
 * Sincronização bidirecional com a API móvel do SGE.
 *
 *  ENVIAR (mobile → web):  outbox idempotente → POST /api/mobile/sync/push (lotes de 50).
 *                          Só os campos alterados são enviados, o servidor faz merge (field-level).
 *  RECEBER (web → mobile): GET /api/mobile/sync/delta por coleção, com marca de água `updated_at`.
 *                          Documentos com alterações locais pendentes não são sobrescritos.
 *  EXCLUSÕES:              tombstones do servidor (`deleted`) + reconciliação numa leitura completa
 *                          (cobre exclusões feitas diretamente pela web). Paginação por `cursor`.
 */
class SyncEngine(private val db: Db, private val api: Api) {

    val state = MutableStateFlow(SyncState(pending = db.outboxCount()))
    private val lock = Mutex()
    private var allowed: Set<String>? = null

    /** Chamado quando os dados locais mudaram (para as ecrãs recarregarem). */
    @Volatile var onChanged: () -> Unit = {}

    fun refreshPending() = state.update { it.copy(pending = db.outboxCount()) }

    /** @return true se concluiu uma ronda (mesmo com erros parciais); false se já estava a correr. */
    suspend fun sync(full: Boolean = false): Boolean = withContext(Dispatchers.IO) {
        if (!lock.tryLock()) return@withContext false
        try {
            state.update { it.copy(running = true, error = null) }
            var changed = false
            var status = push()
            if (status == Status.OK) {
                val r = pull(full)
                status = r.first
                changed = r.second
            }
            state.update {
                it.copy(
                    running = false,
                    pending = db.outboxCount(),
                    lastSyncMs = if (status == Status.OK) System.currentTimeMillis() else it.lastSyncMs,
                    offline = status == Status.OFFLINE,
                    authExpired = status == Status.AUTH,
                    subscriptionExpired = status == Status.SUBSCRIPTION,
                    error = when (status) {
                        Status.ERROR -> lastError ?: "Falha na sincronização."
                        Status.SUBSCRIPTION -> "Subscrição da instituição expirada: envio de alterações bloqueado."
                        else -> null
                    },
                )
            }
            if (changed) onChanged()
            true
        } finally {
            lock.unlock()
        }
    }

    private var lastError: String? = null

    // ------------------------------------------------------------------ ENVIAR

    private fun push(): Status {
        lastError = null
        while (true) {
            val ops = db.outboxBatch(50)
            if (ops.isEmpty()) return Status.OK

            val arr = JSONArray()
            for (op in ops) {
                arr.put(
                    JSONObject()
                        .put("collection", op.col)
                        .put("docId", op.id)
                        .put("action", op.action)
                        .put("payload", runCatching { JSONObject(op.payload) }.getOrDefault(JSONObject()))
                        .put("idempotencyKey", op.idem)
                )
            }
            val r = api.post("/api/mobile/sync/push", JSONObject().put("operations", arr))
            when {
                r.networkError -> return Status.OFFLINE
                r.code == 401 -> return Status.AUTH
                r.code == 403 && r.errorCode == "subscription_expired" -> return Status.SUBSCRIPTION
                !r.ok -> {
                    ops.forEach { db.outboxBump(it.seq, r.errorMessage) }
                    lastError = r.errorMessage
                    return Status.ERROR
                }
            }

            val byKey = HashMap<String, JSONObject>()
            val results = r.json?.optJSONArray("results") ?: JSONArray()
            for (i in 0 until results.length()) {
                val o = results.optJSONObject(i) ?: continue
                byKey[o.optString("idempotencyKey")] = o
            }
            var progressed = false
            for (op in ops) {
                val res = byKey[op.idem]
                val st = res?.optString("status")
                if (st == "applied" || st == "skipped") {
                    db.outboxDelete(op.seq); progressed = true
                } else if (st == "rejected") {
                    // Rejeitada de forma definitiva (ex.: acesso entre instituições): descarta e regista.
                    db.outboxDelete(op.seq); progressed = true
                    val reason = res?.optString("reason").orEmpty().ifBlank { "Operação rejeitada pelo servidor." }
                    lastError = reason
                    db.setMeta("last_rejected", "${op.col}/${op.id}: $reason")
                } else {
                    db.outboxBump(op.seq, "sem resultado")
                }
            }
            if (!progressed) return Status.ERROR
        }
    }

    // ------------------------------------------------------------------ RECEBER

    private fun pull(full: Boolean): Pair<Status, Boolean> {
        if (allowed == null) {
            val cfg = api.get("/api/mobile/sync/config")
            val cols = cfg.json?.optJSONObject("sync")?.optJSONArray("collections")
            if (cfg.ok && cols != null) {
                val s = HashSet<String>()
                for (i in 0 until cols.length()) s.add(cols.optString(i))
                allowed = s
            }
        }
        val cols = Modules.collections.filter { allowed == null || allowed!!.contains(it) }
        var changed = false
        var failures = 0
        for (col in cols) {
            val (st, ch) = pullCollection(col, full)
            if (ch) changed = true
            when (st) {
                Status.AUTH, Status.OFFLINE -> return st to changed
                Status.ERROR -> failures++
                else -> {}
            }
        }
        if (failures > 0) {
            lastError = "$failures coleção(ões) não sincronizaram."
            return Status.ERROR to changed
        }
        return Status.OK to changed
    }

    private fun updatedKey(col: String) = if (col == "planoAulas") "updatedAt" else "updated_at"

    /** Recua 2 min na marca de água para tolerar relógios dos clientes web desfasados. */
    private fun safeSince(wm: String): String = try {
        Instant.parse(wm).minusSeconds(120).toString()
    } catch (e: Exception) {
        wm
    }

    private fun pullCollection(col: String, full: Boolean): Pair<Status, Boolean> {
        val pageSize = 250
        val uKey = updatedKey(col)
        var wm = if (full) "" else db.meta("wm:$col").orEmpty()
        var since = if (wm.isEmpty()) "" else safeSince(wm)
        var cursor = ""
        var changed = false
        var triedFallback = false
        var guard = 0
        val seen = HashSet<String>()
        val wasFull = since.isEmpty()

        while (guard++ < 400) {
            val q = StringBuilder("/api/mobile/sync/delta?collection=").append(URLEncoder.encode(col, "UTF-8")).append("&limit=").append(pageSize)
            if (since.isNotEmpty()) q.append("&since=").append(URLEncoder.encode(since, "UTF-8"))
            if (cursor.isNotEmpty()) q.append("&cursor=").append(URLEncoder.encode(cursor, "UTF-8"))
            val r = api.get(q.toString())

            if (r.networkError) return Status.OFFLINE to changed
            if (r.code == 401) return Status.AUTH to changed
            if (r.code == 403 && r.errorCode == "forbidden_collection") return Status.OK to changed   // sem permissão neste módulo
            if (!r.ok) {
                if (since.isNotEmpty() && !triedFallback) {      // último recurso: volta a uma leitura completa
                    triedFallback = true; since = ""; wm = ""; cursor = ""; seen.clear()
                    continue
                }
                return Status.ERROR to changed
            }
            val js = r.json ?: return Status.ERROR to changed

            val arr = js.optJSONArray("items") ?: JSONArray()
            val items = ArrayList<JSONObject>(arr.length())
            var maxUpdated = ""
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                items.add(o)
                seen.add(o.optString("id"))
                val u = o.optString(uKey, o.optString("updated_at", ""))
                if (u > maxUpdated) maxUpdated = u
            }

            val pending = db.pendingKeys()
            val before = items.count { db.doc(col, it.optString("id")).toString() != it.toString() }
            db.putDocs(col, items, pending)
            if (before > 0) changed = true

            // Exclusões registadas pelo servidor (tombstones).
            val del = js.optJSONArray("deleted")
            if (del != null) for (i in 0 until del.length()) {
                val id = del.optJSONObject(i)?.optString("id").orEmpty()
                if (id.isNotEmpty() && "$col/$id" !in pending && db.doc(col, id) != null) { db.deleteDoc(col, id); changed = true }
            }

            if (maxUpdated > wm) { wm = maxUpdated; db.setMeta("wm:$col", wm) }

            val more = js.optBoolean("hasMore", false)
            val next = js.optString("nextCursor", "")
            if (more && next.isNotEmpty()) { cursor = next; continue }
            break
        }

        // Leitura completa concluída: o que não veio do servidor foi apagado (ex.: exclusão feita na web).
        if (wasFull || triedFallback) {
            val pending = db.pendingKeys()
            for (id in db.ids(col)) {
                if (id !in seen && "$col/$id" !in pending) { db.deleteDoc(col, id); changed = true }
            }
        }
        return Status.OK to changed
    }
}
