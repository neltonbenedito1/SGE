package com.sysedu.sge.data

import org.json.JSONObject
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneOffset

/** Regista presença por QR/crachá com as mesmas regras do leitor da web (ValidarPresencaModal / registerCheckIn). */
object Attendance {
    private val DAYS = listOf("Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado")

    private fun dayName(dateStr: String): String {
        val d = runCatching { java.time.LocalDate.parse(dateStr) }.getOrNull() ?: return ""
        return DAYS[d.dayOfWeek.value % 7]
    }

    private fun periodFor(t: LocalTime): String {
        val total = t.hour * 60 + t.minute
        return when {
            total in 420..665 -> "manha"
            total in 725..1020 -> "tarde"
            total in 1085..1365 -> "noite"
            t.hour < 12 -> "manha"
            t.hour < 18 -> "tarde"
            else -> "noite"
        }
    }

    private fun minutes(s: String): Int {
        if (s.isBlank()) return 0
        val p = s.split(":")
        return (p.getOrNull(0)?.toIntOrNull() ?: 0) * 60 + (p.getOrNull(1)?.toIntOrNull() ?: 0)
    }

    data class Result(val ok: Boolean, val message: String)

    suspend fun process(repo: Repo, text: String): Result {
        val role = repo.role
        if (role !in setOf("admin", "tenant_admin", "director", "docente") ) {
            return Result(false, "Sem permissão para validar presenças.")
        }
        val parsed = runCatching { JSONObject(text) }.getOrNull() ?: JSONObject().put("code", text.trim())
        val tid = parsed.optString("tenant_id")
        if (tid.isNotBlank() && tid != repo.tenantId) return Result(false, "ACESSO NEGADO: este crachá pertence a outra instituição.")

        val raw = listOf("student_id", "id", "matricula", "registro_id", "user_id", "code")
            .map { parsed.optString(it) }.firstOrNull { it.isNotBlank() }?.lowercase()?.trim().orEmpty()
        if (raw.isEmpty()) return Result(false, "QR Code sem identificação válida.")

        val student = repo.docs("estudantes").firstOrNull {
            it.optString("id").lowercase() == raw || it.optString("numero_matricula").lowercase() == raw ||
                it.optString("user_id").lowercase() == raw || it.optString("qr_code_data").let { q -> q.isNotEmpty() && q.contains(raw) }
        }
        val teacher = if (student == null) repo.docs("docentes").firstOrNull {
            it.optString("id").lowercase() == raw || it.optString("numero_registro").lowercase() == raw
        } else null

        val item = student ?: teacher ?: return Result(false, "Nenhum estudante ou docente encontrado com o código \"$raw\".")
        val tipo = if (student != null) "estudante" else "docente"
        val esc = parsed.optString("escola_id")
        if (esc.isNotBlank() && item.optString("escola_id").isNotBlank() && esc != item.optString("escola_id")) {
            return Result(false, "ACESSO NEGADO: este crachá pertence a outra escola/unidade.")
        }
        if (student != null && (student.optBoolean("cracha_inutilizado", false) || (student.has("ativo") && !student.optBoolean("ativo", true)))) {
            return Result(false, "CRACHÁ INUTILIZADO: ${student.optString("nome")} está suspenso ou inactivo.")
        }
        val nome = item.optString("nome").ifBlank { if (tipo == "estudante") "Estudante Sem Nome" else "Docente Sem Nome" }

        val now = Instant.now()
        val dateStr = now.atZone(ZoneOffset.UTC).toLocalDate().toString()   // a web usa a data UTC
        val local = java.time.LocalTime.now()
        val period = periodFor(local)
        val today = dayName(dateStr)

        // agenda de hoje (como na web: classes da turma / do docente)
        val classes = repo.docs("classes")
        val hasAgenda = classes.any { c ->
            val owns = if (tipo == "estudante") item.optString("turma_id").isNotBlank() && c.optString("turma_id") == item.optString("turma_id")
            else c.optString("docente_id") == item.optString("id")
            if (!owns) return@any false
            val cd = c.optString("dia_semana").ifBlank { c.optString("data").takeIf { it.isNotBlank() }?.let { dayName(it.take(10)) } ?: "" }.lowercase()
            cd.contains(today.lowercase()) || today.lowercase().contains(cd)
        }
        if (!hasAgenda) return Result(false, "Presença não validada: $nome não possui agenda para hoje ($today).")

        val school = repo.docs("escolas").firstOrNull { it.optString("id") == item.optString("escola_id") }
        var status = "presente"
        if (school?.optBoolean("controlar_assiduidade", false) == true) {
            val tol = school.optString(when (period) { "manha" -> "tolerancia_manha"; "tarde" -> "tolerancia_tarde"; else -> "tolerancia_noite" })
            if (tol.isNotBlank() && minutes("%02d:%02d".format(local.hour, local.minute)) > minutes(tol)) status = "atrasado"
        }

        val m = Modules.byId("assiduidade")!!
        val existing = repo.docs("assiduidade_logs").firstOrNull {
            it.optString("registro_id") == item.optString("id") && it.optString("periodo") == period && it.optString("timestamp").startsWith(dateStr)
        }
        val ts = now.toString()
        if (existing != null) {
            repo.save(m, existing.optString("id"), JSONObject().put("status", status).put("data", dateStr).put("timestamp", ts).put("tipo_registro", "scan"))
            return Result(true, "Presença actualizada: $nome — $status.")
        }
        val turmaNome = repo.docs("turmas").firstOrNull { it.optString("id") == item.optString("turma_id") }?.optString("nome").orEmpty()
        repo.save(m, null, JSONObject()
            .put("escola_id", item.optString("escola_id")).put("tipo", tipo).put("registro_id", item.optString("id")).put("nome", nome)
            .put("numero_identificacao", if (tipo == "estudante") item.optString("numero_matricula").ifBlank { "N/D" } else item.optString("numero_registro").ifBlank { "N/D" })
            .put("turma_id", if (tipo == "estudante") item.optString("turma_id") else "").put("turma_nome", if (tipo == "estudante") turmaNome else "")
            .put("periodo", period).put("timestamp", ts).put("data", dateStr).put("status", status).put("tipo_registro", "scan").put("observacao", ""))
        return Result(true, "Presença registada: $nome — $status.")
    }
}
