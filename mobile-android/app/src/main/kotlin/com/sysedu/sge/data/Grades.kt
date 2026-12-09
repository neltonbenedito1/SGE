package com.sysedu.sge.data

import org.json.JSONObject
import kotlin.math.roundToLong

/**
 * Regras de cálculo das pautas — cópia fiel da lógica da web (TenantPortal, modalType 'pauta'):
 *  - Escola (e qualquer tipo não universitário/instituto): média das avaliações, exame e reavaliação, nota de aprovação/admissão da configuração.
 *  - Universidade: frequências 40/40/20, exame normal e de recurso.
 *  - Instituto: avaliação teórica 30% / prática 50% / projecto integrador 20%.
 * A publicação (que dispara notificações aos encarregados) continua a ser feita só na web.
 */
object Grades {
    enum class Tipo { ESCOLA, UNIVERSIDADE, INSTITUTO }

    fun tipo(inst: String?): Tipo = when ((inst ?: "escola").lowercase()) {
        "universidade" -> Tipo.UNIVERSIDADE
        "instituto" -> Tipo.INSTITUTO
        else -> Tipo.ESCOLA
    }

    private fun f(key: String, label: String, t: FT = FT.NUMBER, opts: List<String> = emptyList(), ref: String? = null, req: Boolean = false) =
        Field(key, label, t, opts, ref, required = req)

    private val base = listOf(
        f("estudante_id", "Estudante", FT.REF, ref = "estudantes", req = true),
        f("classe_id", "Disciplina", FT.REF, ref = "classes", req = true),
    )

    fun fields(t: Tipo): List<Field> = when (t) {
        Tipo.ESCOLA -> base + listOf(
            f("trimestre", "Trimestre", FT.SELECT, listOf("1º Trimestre", "2º Trimestre", "3º Trimestre")),
            f("num_avaliacoes", "Nº de avaliações", FT.SELECT, listOf("1", "2", "3")),
            f("avaliacao_1", "Avaliação 1 (0-20)"), f("avaliacao_2", "Avaliação 2 (0-20)"), f("avaliacao_3", "Avaliação 3 (0-20)"),
            f("nota_exame", "Nota de exame (0-20)"), f("nota_reavaliacao", "Reavaliação (0-20)"),
            f("media_final", "Média final (calculada)"), f("situacao", "Situação (calculada)", FT.TEXT),
            f("observacao", "Observação", FT.LONG),
        )
        Tipo.UNIVERSIDADE -> base + listOf(
            f("semestre", "Semestre", FT.SELECT, listOf("1º Semestre", "2º Semestre")),
            f("frequencia_1", "Frequência 1 (0-20)"), f("frequencia_2", "Frequência 2 (0-20)"), f("trabalho_pratico", "Trabalho prático (0-20)"),
            f("exame_normal", "Exame normal (0-20)"), f("exame_recurso", "Exame de recurso (0-20)"), f("creditos_ects", "Créditos (ECTS)"),
            f("media_final", "Média final (calculada)"), f("situacao", "Situação (calculada)", FT.TEXT),
            f("observacao", "Observação", FT.LONG),
        )
        Tipo.INSTITUTO -> base + listOf(
            f("modulo_periodo", "Módulo"),
            f("avaliacao_teorica", "Avaliação teórica (0-20)"), f("avaliacao_pratica", "Avaliação prática (0-20)"), f("projecto_integrador", "Projecto integrador (0-20)"),
            f("media_final", "Média final (calculada)"), f("situacao", "Situação (calculada)", FT.TEXT),
            f("observacao", "Observação", FT.LONG),
        )
    }

    /** Campos que o utilizador não edita (são calculados). */
    val computed = setOf("media_final", "situacao")

    private fun JSONObject.num(k: String): Double? {
        if (!has(k) || isNull(k)) return null
        val v = opt(k)
        if (v is String && v.isBlank()) return null
        return when (v) { is Number -> v.toDouble(); else -> v.toString().replace(',', '.').toDoubleOrNull() }
    }

    private fun r2(x: Double) = (x * 100).roundToLong() / 100.0

    /**
     * Valida e calcula. `v` já contém os valores do formulário (campos em branco ausentes/NULL).
     * Preenche média/situação e campos auxiliares exactamente como a web. @return mensagem de erro ou null.
     */
    fun apply(tipo: Tipo, v: JSONObject, passGrade: Double, admitGrade: Double, existingStatus: String?): String? {
        fun bad(x: Double?) = x != null && (x < 0 || x > 20)
        val today = java.time.LocalDate.now().toString()
        v.put("status", existingStatus?.takeIf { it.isNotBlank() } ?: "rascunho")
        v.put("data_lancamento", today)

        when (tipo) {
            Tipo.UNIVERSIDADE -> {
                val f1 = v.num("frequencia_1"); val f2 = v.num("frequencia_2"); val tp = v.num("trabalho_pratico")
                val exN = v.num("exame_normal"); val exR = v.num("exame_recurso")
                if (listOf(f1, f2, tp, exN, exR).any { bad(it) }) return "As notas universitárias devem estar entre 0 e 20 valores."
                val ects = v.num("creditos_ects") ?: 6.0
                val mediaFreq: Double? = when {
                    f1 != null && f2 != null -> if (tp != null) f1 * 0.4 + f2 * 0.4 + tp * 0.2 else (f1 + f2) / 2
                    f1 != null -> f1
                    else -> null
                }
                var st = "Pendente"
                var mf: Double? = mediaFreq
                if (mediaFreq != null) {
                    st = if (f1 != null && f2 != null) {
                        if (mediaFreq >= 14) "Dispensado (Aprovado)" else if (mediaFreq >= 10) "Admitido a Exame" else "Reprovado por Frequência"
                    } else "Frequência em Curso"
                }
                if (exN != null && mediaFreq != null) {
                    mf = (mediaFreq + exN) / 2
                    st = if (exN >= 10 && mf >= 10) "Aprovado no Exame" else "Reprovado no Exame (Recurso)"
                }
                if (exR != null && mediaFreq != null) {
                    mf = (mediaFreq + exR) / 2
                    st = if (exR >= 10 && mf >= 10) "Aprovado no Recurso" else "Reprovado no Recurso"
                }
                val finalM = mf?.let { r2(it) } ?: mediaFreq?.let { r2(it) } ?: 0.0
                if (mediaFreq != null) v.put("media_frequencia", r2(mediaFreq)) else v.put("media_frequencia", JSONObject.NULL)
                v.put("creditos_ects", ects)
                if (!v.has("semestre") || v.optString("semestre").isBlank()) v.put("semestre", "1º Semestre")
                v.put("media_final", finalM); v.put("nota_media", finalM)
                v.put("situacao", st); v.put("status_estudante", st); v.put("tipo_instituicao_origem", "universidade")
            }
            Tipo.INSTITUTO -> {
                val at = v.num("avaliacao_teorica"); val ap = v.num("avaliacao_pratica"); val pi = v.num("projecto_integrador")
                if (listOf(at, ap, pi).any { bad(it) }) return "As avaliações modulares devem estar entre 0 e 20 valores."
                var score = 0.0; var weight = 0.0
                if (at != null) { score += at * 0.3; weight += 0.3 }
                if (ap != null) { score += ap * 0.5; weight += 0.5 }
                if (pi != null) { score += pi * 0.2; weight += 0.2 }
                val media = if (weight > 0) score / weight else 0.0
                val st = if (weight > 0) (if (media >= 16) "Apto com Distinção" else if (media >= 10) "Apto" else "Ainda Não Apto") else "Pendente"
                if (!v.has("modulo_periodo") || v.optString("modulo_periodo").isBlank()) v.put("modulo_periodo", "Módulo 01")
                v.put("media_final", r2(media)); v.put("nota_media", r2(media))
                v.put("competencia_status", st); v.put("situacao", st); v.put("status_estudante", st); v.put("tipo_instituicao_origem", "instituto")
            }
            Tipo.ESCOLA -> {
                val n = v.optString("num_avaliacoes").toIntOrNull() ?: v.optInt("num_avaliacoes", 3)
                val nAval = if (n in 1..3) n else 3
                v.put("num_avaliacoes", nAval)
                val grades = ArrayList<Double>()
                v.num("avaliacao_1")?.let { grades.add(it) }
                if (nAval >= 2) v.num("avaliacao_2")?.let { grades.add(it) }
                if (nAval >= 3) v.num("avaliacao_3")?.let { grades.add(it) }
                val exam = v.num("nota_exame"); val reav = v.num("nota_reavaliacao")
                if (grades.any { bad(it) }) return "Todas as notas de avaliação devem estar compreendidas entre 0 e 20 valores."
                if (bad(exam)) return "A nota de exame deve estar compreendida entre 0 e 20 valores."
                if (bad(reav)) return "A nota de reavaliação deve estar compreendida entre 0 e 20 valores."

                val mediaFreq = if (grades.isNotEmpty()) grades.sum() / grades.size else 0.0
                var st = "Pendente"
                if (grades.isNotEmpty()) {
                    st = if (mediaFreq < admitGrade) "Reprovado" else if (mediaFreq >= 15) "Aprovado" else "Admitido"
                }
                var mf = mediaFreq
                if (exam != null) {
                    mf = (mediaFreq + exam) / 2
                    if (exam < passGrade) {
                        st = "Reprovado"
                        if (reav != null) { st = if (reav < passGrade) "Reprovado" else "Aprovado na Reavaliação"; mf = (mediaFreq + reav) / 2 }
                    } else {
                        if (mf >= passGrade) st = "Aprovado"
                        else {
                            st = "Reprovado"
                            if (reav != null) { st = if (reav < passGrade) "Reprovado" else "Aprovado na Reavaliação"; mf = (mediaFreq + reav) / 2 }
                        }
                    }
                }
                // campos em branco ficam como a web grava: ''
                for (k in listOf("avaliacao_1", "avaliacao_2", "avaliacao_3")) if (v.num(k) == null) v.put(k, "")
                if (nAval < 2) v.put("avaliacao_2", ""); if (nAval < 3) v.put("avaliacao_3", "")
                v.put("media_avaliacoes", r2(mediaFreq))
                v.put("media_final", r2(mf)); v.put("nota_media", r2(mf))
                v.put("situacao", st); v.put("status_estudante", st); v.put("tipo_instituicao_origem", "escola")
            }
        }
        return null
    }
}
