package com.sysedu.sge.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONObject

/**
 * Armazenamento cifrado (AES-256, chave no Android Keystore) para o token de acesso,
 * dados da sessão e preferências de segurança.
 */
class SecureStore(private val ctx: Context) {

    private val prefs: SharedPreferences = open()

    private fun open(): SharedPreferences {
        fun create(): SharedPreferences {
            val key = MasterKey.Builder(ctx).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
            return EncryptedSharedPreferences.create(
                ctx, "sge_secure", key,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        }
        return try {
            create()
        } catch (e: Exception) {
            // Keystore corrompido/restaurado noutro aparelho: recomeça limpo (exige novo login).
            ctx.deleteSharedPreferences("sge_secure")
            create()
        }
    }

    var token: String?
        get() = prefs.getString("token", null)
        set(v) = prefs.edit().apply { if (v == null) remove("token") else putString("token", v) }.apply()

    var userJson: String?
        get() = prefs.getString("user", null)
        set(v) = prefs.edit().apply { if (v == null) remove("user") else putString("user", v) }.apply()

    /** "system" | "dark" | "light" */
    var theme: String
        get() = prefs.getString("theme", "dark") ?: "dark"
        set(v) = prefs.edit().putString("theme", v).apply()

    /** Bloqueio com biometria / código do telemóvel. Ativo por defeito. */
    var lockEnabled: Boolean
        get() = prefs.getBoolean("lock", true)
        set(v) = prefs.edit().putBoolean("lock", v).apply()

    /** Segundos em segundo plano antes de voltar a exigir desbloqueio. */
    var lockTimeoutSec: Int
        get() = prefs.getInt("lock_timeout", 30)
        set(v) = prefs.edit().putInt("lock_timeout", v).apply()

    var lastUserId: String?
        get() = prefs.getString("last_uid", null)
        set(v) = prefs.edit().apply { if (v == null) remove("last_uid") else putString("last_uid", v) }.apply()

    val isLoggedIn: Boolean get() = !token.isNullOrEmpty()

    fun user(): JSONObject? = userJson?.let { runCatching { JSONObject(it) }.getOrNull() }

    /** Termina a sessão (mantém preferências de tema/bloqueio). */
    fun clearSession() {
        prefs.edit().remove("token").remove("user").apply()
    }
}
