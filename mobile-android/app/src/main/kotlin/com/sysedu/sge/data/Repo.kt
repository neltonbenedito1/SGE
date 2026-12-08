package com.sysedu.sge.data

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.sysedu.sge.sync.SyncWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

sealed class LoginResult {
    object Success : LoginResult()
    data class Failure(val message: String) : LoginResult()
}

/** Fachada única: autenticação, leitura/escrita local e disparo da sincronização. */
class Repo(private val ctx: Context) {

    val store = SecureStore(ctx)
    val db = Db(ctx)
    val api = Api(store)
    val engine = SyncEngine(db, api)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Incrementa sempre que os dados locais mudam – as ecrãs reagem a isto. */
    val version = MutableStateFlow(0)

    init {
        engine.onChanged = { bump() }
    }

    private fun bump() { version.value = version.value + 1 }

    // ------------------------------------------------------------ sessão

    val role: String
        get() {
            val u = store.user() ?: return "estudante"
            return u.optString("tipo").ifBlank { u.optString("role") }.ifBlank { "estudante" }
        }
    val userName: String get() = store.user()?.optString("nome").orEmpty()
    val userEmail: String get() = store.user()?.optString("email").orEmpty()
    val tenantId: String get() = store.user()?.optString("tenant_id").orEmpty()
    val institutionName: String get() = db.meta("inst_nome").orEmpty()
    val currency: String get() = db.meta("moeda") ?: "MZN"
    val isSuperAdmin: Boolean get() = role == "super_admin" || role == "superadmin" || role == "suporte"

    suspend fun loginWithPassword(email: String, password: String): LoginResult = withContext(Dispatchers.IO) {
        val body = JSONObject().put("email", email.trim().lowercase()).put("password", password).put("platform", "android")
        val r = api.post("/api/mobile/auth/login", body, withAuth = false)
        val js = r.json
        if (!r.ok || js == null || !js.optBoolean("ok")) return@withContext LoginResult.Failure(r.errorMessage)
        val token = js.optString("mobileToken").ifBlank { js.optString("token") }
        if (token.isBlank()) return@withContext LoginResult.Failure("O servidor não devolveu o token de acesso.")
        finishLogin(token, js)
    }

    suspend fun loginWithToken(rawToken: String): LoginResult = withContext(Dispatchers.IO) {
        val t = rawToken.trim()
        if (!Regex("^syse_[a-fA-F0-9]{16}\\.[a-fA-F0-9]{32,}$").matches(t)) {
            return@withContext LoginResult.Failure("Formato de token inválido.")
        }
        val r = api.post("/api/mobile/auth/token-login", JSONObject().put("token", t), withAuth = false)
        val js = r.json
        if (!r.ok || js == null || !js.optBoolean("ok")) return@withContext LoginResult.Failure(r.errorMessage)
        finishLogin(t, js)
    }

    private fun finishLogin(token: String, boot: JSONObject): LoginResult {
        val user = boot.optJSONObject("user") ?: return LoginResult.Failure("Resposta de utilizador inválida.")
        val uid = user.optString("id").ifBlank { user.optString("uid") }
        // Troca de utilizador no mesmo aparelho → apaga dados do anterior.
        if (store.lastUserId != null && store.lastUserId != uid) db.wipe()
        store.lastUserId = uid
        store.token = token
        store.userJson = user.toString()
        // normaliza o papel
        val role = user.optString("tipo").ifBlank { user.optString("role") }
        if (role.isNotBlank() && user.optString("tipo").isBlank()) { user.put("tipo", role); store.userJson = user.toString() }

        boot.optJSONObject("instituicao")?.let {
            db.setMeta("inst_nome", it.optString("nome"))
            db.setMeta("inst_tipo", it.optString("tipoInstituicao"))
            db.setMeta("moeda", it.optString("moeda", "MZN").ifBlank { "MZN" })
        }
        seedFromBootstrap(boot)
        bump()
        schedulePeriodic()
        triggerSync(full = true)
        return LoginResult.Success
    }

    private val bootstrapMap = mapOf(
        "escolas" to "escolas", "docentes" to "docentes", "turmas" to "turmas", "estudantes" to "estudantes",
        "disciplinas" to "classes", "classes_escolares" to "classes_escolares", "cursos" to "cursos",
        "cadeiras" to "cadeiras", "inscricoes_cadeiras" to "inscricoes_cadeiras", "salas" to "salas",
        "calendario" to "calendario", "feriados" to "feriados", "exames_agendamentos" to "exames_agendamentos",
        "planoAulas" to "planoAulas", "atividades" to "atividades", "pautas" to "pautas",
        "assiduidade_logs" to "assiduidade_logs", "livros" to "livros", "faturas_estudantes" to "faturas_estudantes",
        "notificacoes" to "notificacoes",
    )

    private fun seedFromBootstrap(boot: JSONObject) {
        val pending = db.pendingKeys()
        for ((key, col) in bootstrapMap) {
            val arr: JSONArray = boot.optJSONArray(key) ?: continue
            val list = ArrayList<JSONObject>(arr.length())
            for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { list.add(it) }
            db.putDocs(col, list, pending)
        }
    }

    /** Sessão expirada no servidor: pede novo login mas MANTÉM dados locais e alterações por enviar. */
    fun expireSession() {
        store.token = null
        engine.state.value = engine.state.value.copy(authExpired = false)
    }

    fun logout() {
        WorkManager.getInstance(ctx).cancelUniqueWork("sge-periodic")
        store.clearSession()
        db.wipe()
        store.lastUserId = null
        engine.state.value = SyncState()
        bump()
    }

    // ------------------------------------------------------------ leitura

    suspend fun docs(col: String): List<JSONObject> = withContext(Dispatchers.IO) { db.docs(col) }
    suspend fun doc(col: String, id: String): JSONObject? = withContext(Dispatchers.IO) { db.doc(col, id) }
    suspend fun pendingKeys(): Set<String> = withContext(Dispatchers.IO) { db.pendingKeys() }

    suspend fun count(col: String): Int = withContext(Dispatchers.IO) { db.count(col) }

    /** KPIs do dashboard, calculados sempre sobre os dados locais (portanto em sintonia com a web). */
    suspend fun dashboard(): Map<String, Number> = withContext(Dispatchers.IO) {
        val faturas = db.docs("faturas_estudantes")
        val paga = faturas.filter { it.optString("status").equals("pago", true) }.sumOf { it.optDouble("valor", 0.0) }
        val pend = faturas.filter { !it.optString("status").equals("pago", true) }.sumOf { it.optDouble("valor", 0.0) }
        val notifNaoLidas = db.docs("notificacoes").count { !it.optBoolean("lido", false) }
        val ativ = db.docs("atividades").count { val s = it.optString("status"); s != "Finalizada" && s != "Concluída" && s != "concluida" }
        mapOf(
            "escolas" to db.count("escolas"), "docentes" to db.count("docentes"), "turmas" to db.count("turmas"),
            "estudantes" to db.count("estudantes"), "cursos" to db.count("cursos"), "disciplinas" to db.count("classes"),
            "livros" to db.count("livros"), "receita" to paga, "pendente" to pend,
            "notificacoes" to notifNaoLidas, "atividades" to ativ,
        )
    }

    // ------------------------------------------------------------ escrita (offline-first)

    private fun newId(): String = UUID.randomUUID().toString().replace("-", "").take(20)

    private fun same(a: Any?, b: Any?): Boolean =
        (a == null || a == JSONObject.NULL) && (b == null || b == JSONObject.NULL) || a.toString() == b.toString()

    /** Cria/edita um documento localmente e enfileira só os campos alterados para envio. */
    suspend fun save(m: Module, existingId: String?, values: JSONObject): String = withContext(Dispatchers.IO) {
        val now = Instant.now().toString()
        val id = existingId ?: newId()
        val updatedKey = if (m.collection == "planoAulas") "updatedAt" else "updated_at"
        val base = (existingId?.let { db.doc(m.collection, it) }) ?: JSONObject()

        val payload = JSONObject()
        val keys = values.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val nv = values.get(k)
            if (existingId == null || !same(base.opt(k), nv)) payload.put(k, nv)
        }
        if (existingId == null) {
            payload.put("id", id)
            payload.put(m.tenantKey, tenantId)
            payload.put(m.createdKey, now)
        }
        payload.put(updatedKey, now)

        val merged = JSONObject(base.toString())
        val pk = payload.keys()
        while (pk.hasNext()) { val k = pk.next(); merged.put(k, payload.get(k)) }
        merged.put("id", id)
        db.putDoc(m.collection, merged)
        db.enqueue(m.collection, id, "upsert", payload, UUID.randomUUID().toString())
        engine.refreshPending()
        bump()
        triggerSync()
        id
    }

    suspend fun delete(m: Module, id: String) = withContext(Dispatchers.IO) {
        db.deleteDoc(m.collection, id)
        db.dropOutboxFor(m.collection, id)
        db.enqueue(m.collection, id, "delete", JSONObject(), UUID.randomUUID().toString())
        engine.refreshPending()
        bump()
        triggerSync()
    }

    // ------------------------------------------------------------ sincronização

    fun triggerSync(full: Boolean = false) {
        if (!store.isLoggedIn) return
        scope.launch {
            engine.sync(full)
            if (engine.state.value.pending > 0) enqueueRetry()
        }
    }

    /** Garante envio mesmo com o app fechado, assim que houver rede. */
    private fun enqueueRetry() {
        val req = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("sge-retry", ExistingWorkPolicy.REPLACE, req)
    }

    private fun schedulePeriodic() {
        val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("sge-periodic", ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    suspend fun syncNow(full: Boolean) = engine.sync(full)
}
