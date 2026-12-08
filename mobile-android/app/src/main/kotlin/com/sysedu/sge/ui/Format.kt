package com.sysedu.sge.ui

import com.sysedu.sge.data.FT
import com.sysedu.sge.data.Field
import com.sysedu.sge.data.Module
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale

/** Mapa coleção → (id → documento) para resolver referências (ex.: turma_id → nome da turma). */
typealias Lookup = Map<String, Map<String, JSONObject>>

fun labelOf(o: JSONObject): String {
    for (k in listOf("nome", "titulo", "topico", "disciplina_nome", "assunto", "descricao", "tipo")) {
        val v = o.optString(k, "")
        if (v.isNotBlank() && v != "null") return v
    }
    return o.optString("id")
}

fun formatNumber(d: Double): String =
    if (d == Math.floor(d) && !d.isInfinite()) NumberFormat.getIntegerInstance(Locale("pt", "PT")).format(d.toLong())
    else NumberFormat.getNumberInstance(Locale("pt", "PT")).apply { maximumFractionDigits = 2 }.format(d)

fun money(d: Double, currency: String) = "${formatNumber(d)} $currency"

fun displayValue(m: Module, key: String, o: JSONObject, lookup: Lookup, currency: String): String {
    if (!o.has(key) || o.isNull(key)) return ""
    val f: Field? = m.fields.firstOrNull { it.key == key }
    val raw = o.opt(key)
    if (f == null) {
        return if (key == "valor") money(o.optDouble(key, 0.0), currency) else raw.toString()
    }
    return when (f.type) {
        FT.REF -> {
            val id = raw.toString()
            lookup[f.ref]?.get(id)?.let { labelOf(it) } ?: id
        }
        FT.BOOL -> if (o.optBoolean(key, false)) "Sim" else "Não"
        FT.NUMBER -> {
            val d = o.optDouble(key, Double.NaN)
            if (d.isNaN()) raw.toString()
            else if (key.contains("valor") || key.contains("propina")) money(d, currency) else formatNumber(d)
        }
        else -> raw.toString()
    }
}

fun titleOf(m: Module, o: JSONObject, lookup: Lookup, currency: String): String {
    for (k in m.titleKeys) {
        val v = displayValue(m, k, o, lookup, currency)
        if (v.isNotBlank()) return v
    }
    return o.optString("id")
}

fun subtitleOf(m: Module, o: JSONObject, lookup: Lookup, currency: String): String =
    m.subtitleKeys.map { displayValue(m, it, o, lookup, currency) }.filter { it.isNotBlank() }.joinToString(" · ")
