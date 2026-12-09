package com.sysedu.sge.data

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.storage.FirebaseStorage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.time.Instant

/**
 * Sessão Firebase do telemóvel (custom token emitido pelo backend) → sincronização instantânea.
 *
 * O Firestore é usado como "canal de mudanças": um listener por colecção (filtrado pelo tenant e por
 * `updated_at` > início da sessão) avisa quando algo muda na web ou noutro aparelho; o app então executa
 * imediatamente um delta pela API (que aplica papéis, escopo e tombstones). Escritas continuam a ir pela API.
 * Se o backend não tiver o segredo da conta de serviço (501), o app mantém a consulta periódica.
 */
class Realtime(private val ctx: Context, private val api: Api) {

    val active = MutableStateFlow(false)
    @Volatile var onSignal: () -> Unit = {}

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var regs = mutableListOf<ListenerRegistration>()
    private var debounce: Job? = null
    private var app: FirebaseApp? = null
    private var storageBucket: String = ""
    private var tenantStarted: String = ""

    /** @return true se a sessão ficou ativa. */
    suspend fun start(tenantId: String, collections: Collection<String>, tenantKeyOf: (String) -> String, updatedKeyOf: (String) -> String): Boolean {
        if (active.value && tenantStarted == tenantId) return true
        stop()
        try {
            val r = api.post("/api/mobile/auth/firebase-token", JSONObject())
            val js = r.json
            if (!r.ok || js == null || js.optString("customToken").isBlank()) return false
            val fb = js.optJSONObject("firebase") ?: return false
            val name = "sge-mobile"
            val options = FirebaseOptions.Builder()
                .setApiKey(fb.optString("apiKey")).setApplicationId(fb.optString("appId"))
                .setProjectId(fb.optString("projectId"))
                .apply { fb.optString("storageBucket").takeIf { it.isNotBlank() }?.let { setStorageBucket(it) } }
                .build()
            val a = FirebaseApp.getApps(ctx).firstOrNull { it.name == name } ?: FirebaseApp.initializeApp(ctx, options, name)
            app = a
            storageBucket = fb.optString("storageBucket")
            FirebaseAuth.getInstance(a).signInWithCustomToken(js.optString("customToken")).await()

            val dbId = fb.optString("firestoreDatabaseId").ifBlank { "(default)" }
            val fs = FirebaseFirestore.getInstance(a, dbId)
            val startIso = Instant.now().minusSeconds(5).toString()
            var failures = 0
            for (col in collections) {
                if (col == "tenants" || col == "users") continue
                val q = fs.collection(col).whereEqualTo(tenantKeyOf(col), tenantId).whereGreaterThan(updatedKeyOf(col), startIso)
                regs.add(q.addSnapshotListener { snap, err ->
                    if (err != null) { failures++; if (failures >= collections.size / 2) active.value = false; return@addSnapshotListener }
                    if (snap != null && !snap.metadata.hasPendingWrites() && snap.documentChanges.isNotEmpty()) signal()
                })
            }
            tenantStarted = tenantId
            active.value = true
            return true
        } catch (e: Exception) {
            stop()
            return false
        }
    }

    private fun signal() {
        debounce?.cancel()
        debounce = scope.launch { delay(400); onSignal() }
    }

    fun stop() {
        regs.forEach { runCatching { it.remove() } }
        regs = mutableListOf()
        runCatching { app?.let { FirebaseAuth.getInstance(it).signOut() } }
        active.value = false
        tenantStarted = ""
    }

    /** Envia um ficheiro para o Storage do tenant e devolve o URL de download (exige sessão Firebase ativa). */
    suspend fun upload(tenantId: String, name: String, mime: String, bytes: ByteArray): String? {
        val a = app ?: return null
        if (!active.value) return null
        return try {
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").takeLast(80)
            val st = if (storageBucket.isNotBlank()) FirebaseStorage.getInstance(a, "gs://$storageBucket") else FirebaseStorage.getInstance(a)
            val ref = st.reference.child("tenants/$tenantId/anexos/${System.currentTimeMillis()}_$safe")
            ref.putBytes(bytes, com.google.firebase.storage.StorageMetadata.Builder().setContentType(mime).build()).await()
            ref.downloadUrl.await().toString()
        } catch (e: Exception) { null }
    }
}
