package com.sysedu.sge.data

import com.sysedu.sge.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Resposta da API. `code == 0` significa falha de rede (sem ligação / timeout). */
data class ApiResult(val code: Int, val json: JSONObject?, val raw: String = "") {
    val ok: Boolean get() = code in 200..299
    val networkError: Boolean get() = code == 0
    val errorMessage: String
        get() = json?.optString("error")?.takeIf { it.isNotBlank() }
            ?: if (networkError) "Sem ligação ao servidor." else "Erro $code"
    val errorCode: String get() = json?.optString("code") ?: ""
}

class Api(private val store: SecureStore) {

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(45, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val base = BuildConfig.API_BASE_URL

    private fun builder(path: String, withAuth: Boolean, tokenOverride: String?): Request.Builder {
        val b = Request.Builder().url(base + path)
            .header("Accept", "application/json")
            .header("x-app-platform", "android")
            .header("x-app-version", BuildConfig.VERSION_NAME)
        val t = tokenOverride ?: if (withAuth) store.token else null
        if (!t.isNullOrEmpty()) b.header("Authorization", "Bearer $t")
        return b
    }

    private fun exec(req: Request): ApiResult = try {
        http.newCall(req).execute().use { r ->
            val text = r.body?.string().orEmpty()
            val js = runCatching { JSONObject(text) }.getOrNull()
            ApiResult(r.code, js, text)
        }
    } catch (e: IOException) {
        ApiResult(0, null, e.message.orEmpty())
    }

    fun get(path: String): ApiResult = exec(builder(path, true, null).get().build())

    fun post(path: String, body: JSONObject, withAuth: Boolean = true, token: String? = null): ApiResult =
        exec(builder(path, withAuth, token).post(body.toString().toRequestBody(jsonType)).build())
}
