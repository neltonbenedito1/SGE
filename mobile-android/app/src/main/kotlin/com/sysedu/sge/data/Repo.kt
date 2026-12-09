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
    val realtime = Realtime(ctx, api)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Incrementa sempre que os dados locais mudam – as ecrãs reagem a isto. */
    val version = MutableStateFlow(0)

    init {
        engine.onChanged = { bump() }
        realtime.onSignal = { scope.launch { engine.sync() } }
    }

    // ------------------------------------------------------------ permissões por módulo (modulo_acessos + categorias globais)

    data class Perm(val view: Boolean, val create: Boolean, val edit: Boolean, val delete: Boolean)

    /** Incrementa quando as permissões mudam. */
    val permVersion = MutableStateFlow(0)
    @Volatile private var perms: Map<String, Perm>? = loadPerms()

    private fun loadPerms(): Map<String, Perm>? = runCatching {
        val o = JSONObject(db.meta("perms") ?: return null)
        val m = HashMap<String, Perm>()
        for (k in o.keys()) { val p = o.getJSONObject(k); m[k] = Perm(p.optBoolean("visualizar"), p.optBoolean("criar"), p.optBoolean("editar"), p.optBoolean("excluir")) }
        m
    }.getOrNull()

    suspend fun refreshPermissions() = withContext(Dispatchers.IO) {
        val r = api.get("/api/mobile/permissions")
        val mods = r.json?.optJSONObject("modules")
        if (r.ok && mods != null) {
            db.setMeta("perms", mods.toString())
            perms = loadPerms()
            permVersion.value = permVersion.value + 1
        }
    }

    /** Módulos que seguem sempre o papel (regras especiais no servidor). */
    private val roleOnly = setOf("faturas", "notificacoes", "support_portal")

    private fun permOf(m: Module): Perm? = if (m.id in roleOnly) null else perms?.get(m.id)

    fun modules(): List<Module> = Modules.all.filter { m ->
        val p = permOf(m)
        if (p != null) p.view else role in m.viewRoles
    }
    fun canCreate(m: Module): Boolean = m.canCreate && m.editOnly == null && (permOf(m)?.create ?: (role in m.writeRoles))
    fun canEdit(m: Module): Boolean = permOf(m)?.edit ?: (role in m.writeRoles)
    fun canDelete(m: Module): Boolean = m.canDelete && (permOf(m)?.delete ?: (role in m.writeRoles))

    // ------------------------------------------------------------ pautas (regras da web)

    private val instTipo: String get() = db.meta("inst_tipo").orEmpty()

    /** Campos de formulário/detalhe do módulo (pautas variam consoante o tipo de instituição). */
    fun fieldsOf(m: Module): List<Field> = if (m.id == "pauta_geral") Grades.fields(Grades.tipo(instTipo)) else m.fields

    /**
     * Calcula média/situação como a web e completa o payload. @return erro para mostrar ao utilizador, ou null.
     */
    suspend fun preparePauta(values: JSONObject, existingId: String?): String? = withContext(Dispatchers.IO) {
        val existing = existingId?.let { db.doc("pautas", it) }
        if (existing != null && existing.optString("status") == "publicado") {
            return@withContext "Pauta já publicada: a retificação (que notifica encarregados) só pode ser feita na web."
        }
        // mistura valores existentes com os do formulário para calcular sobre o conjunto completo
        val merged = JSONObject(existing?.toString() ?: "{}")
        val it = values.keys(); while (it.hasNext()) { val k = it.next(); merged.put(k, values.get(k)) }
        val cfg = db.docs("configuracoes").firstOrNull()
        val pass = cfg?.optDouble("pautas_nota_aprovacao", 9.5)?.takeIf { !it.isNaN() } ?: 9.5
        val admit = cfg?.optDouble("pautas_nota_admissao", 9.5)?.takeIf { !it.isNaN() } ?: 9.5
        val err = Grades.apply(Grades.tipo(instTipo), merged, pass, admit, existing?.optString("status"))
        if (err != null) return@withContext err
        for (k in listOf("media_final", "nota_media", "situacao", "status_estudante", "media_avaliacoes", "media_frequencia", "tipo_instituicao_origem",
            "competencia_status", "status", "data_lancamento", "num_avaliacoes", "creditos_ects", "semestre", "modulo_periodo", "avaliacao_1", "avaliacao_2", "avaliacao_3")) {
            if (merged.has(k)) values.put(k, merged.get(k))
        }
        if (existing == null) {
            val st = db.doc("estudantes", values.optString("estudante_id"))
            st?.optString("escola_id")?.takeIf { it.isNotBlank() }?.let { values.put("escola_id", it) }
        }
        null
    }

    // ------------------------------------------------------------ super-admin, PDF e anexos

    suspend fun adminOverview(): ApiResult = withContext(Dispatchers.IO) { api.get("/api/mobile/admin/overview") }
    suspend fun adminSetTenantStatus(tenantId: String, status: String): ApiResult = withContext(Dispatchers.IO) {
        api.post("/api/mobile/admin/tenant-status", JSONObject().put("tenantId", tenantId).put("status", status))
    }

    /** Existe PDF (edição activa mais recente) para o livro? */
    suspend fun hasBookPdf(livroId: String): Boolean = withContext(Dispatchers.IO) { latestEdition(livroId) != null }

    private fun latestEdition(livroId: String): JSONObject? = db.docs("edicoes")
        .filter { it.optString("livro_id") == livroId && it.optString("pdf_url").isNotBlank() && it.optBoolean("ativa", true) }
        .maxByOrNull { it.optInt("numero_edicao", 0) }

    /** Materializa o PDF do livro numa cache privada (a web guarda em Base64/data-URI ou URL https). */
    suspend fun bookPdfFile(livroId: String): java.io.File? = withContext(Dispatchers.IO) {
        val ed = latestEdition(livroId) ?: return@withContext null
        val src = ed.optString("pdf_url")
        val dir = java.io.File(ctx.cacheDir, "pdf").apply { mkdirs() }
        val out = java.io.File(dir, "${livroId.replace(Regex("[^A-Za-z0-9_-]"), "_")}_${ed.optInt("numero_edicao", 0)}.pdf")
        if (out.exists() && out.length() > 0) return@withContext out
        try {
            if (src.startsWith("https://")) {
                java.net.URL(src).openStream().use { i -> out.outputStream().use { o -> i.copyTo(o) } }
            } else {
                val b64 = if (src.startsWith("data:")) src.substringAfter(",") else src
                out.writeBytes(android.util.Base64.decode(b64, android.util.Base64.DEFAULT))
            }
            out
        } catch (e: Exception) { out.delete(); null }
    }

    /** Envia um anexo (imagem/PDF até 10 MB) para o Storage; devolve o objecto no formato SupportAttachment da web. */
    suspend fun uploadAttachment(name: String, mime: String, bytes: ByteArray): JSONObject? = withContext(Dispatchers.IO) {
        if (bytes.size > 10 * 1024 * 1024 || !(mime.startsWith("image/") || mime == "application/pdf")) return@withContext null
        ensureRealtime()
        val url = realtime.upload(tenantId, name, mime, bytes) ?: return@withContext null
        JSONObject().put("id", UUID.randomUUID().toString()).put("nome", name).put("tipo", if (mime == "application/pdf") "pdf" else "image")
            .put("mime_type", mime).put("tamanho_bytes", bytes.size).put("url", url)
    }

    private fun tenantKeyOf(col: String) = Modules.all.firstOrNull { it.collection == col }?.tenantKey ?: "tenant_id"
    private fun updatedKeyOf(col: String) = if (col == "planoAulas") "updatedAt" else "updated_at"

    /** Abre (se ainda não estiver) a sessão Firebase para sincronização instantânea. */
    suspend fun ensureRealtime(): Boolean = withContext(Dispatchers.IO) {
        if (store.token.isNullOrEmpty() || tenantId.isBlank()) return@withContext false
        realtime.start(tenantId, Modules.collections, ::tenantKeyOf, ::updatedKeyOf)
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
        perms = null; db.setMeta("perms", "")
        scope.launch { refreshPermissions() }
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
        realtime.stop()
        store.token = null
        engine.state.value = engine.state.value.copy(authExpired = false)
    }

    fun logout() {
        realtime.stop()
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
