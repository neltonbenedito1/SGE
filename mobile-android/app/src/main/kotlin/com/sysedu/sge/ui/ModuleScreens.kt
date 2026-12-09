@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.sysedu.sge.ui

import android.app.DatePickerDialog
import org.json.JSONArray
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import androidx.compose.runtime.mutableStateListOf
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sysedu.sge.data.FT
import com.sysedu.sge.data.Grades
import com.sysedu.sge.data.Field
import com.sysedu.sge.data.Module
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Calendar

// ---------------------------------------------------------------- utilidades

private val sortDesc = mapOf(
    "notificacoes" to "created_at", "assiduidade" to "data", "faturas" to "data_vencimento",
    "calendario" to "data", "exames_agendamentos" to "data", "support_portal" to "created_at",
)

/** Carrega os documentos de todas as coleções referenciadas pelo módulo (para mostrar nomes em vez de IDs). */
private suspend fun loadLookup(repo: Repo, m: Module): Lookup {
    val out = HashMap<String, Map<String, JSONObject>>()
    for (col in m.fields.mapNotNull { it.ref }.toSet()) {
        out[col] = repo.docs(col).associateBy { it.optString("id") }
    }
    return out
}

// ---------------------------------------------------------------- listagem

@Composable
fun ModuleListScreen(
    repo: Repo, m: Module, padding: PaddingValues,
    onOpen: (String) -> Unit,
) {
    val c = Sge.c
    val version by repo.version.collectAsState()
    var items by remember(m.id) { mutableStateOf(listOf<JSONObject>()) }
    var lookup by remember(m.id) { mutableStateOf<Lookup>(emptyMap()) }
    var pending by remember(m.id) { mutableStateOf(setOf<String>()) }
    var query by remember(m.id) { mutableStateOf("") }
    var loaded by remember(m.id) { mutableStateOf(false) }

    LaunchedEffect(version, m.id) {
        lookup = loadLookup(repo, m)
        items = repo.docs(m.collection)
        pending = repo.pendingKeys()
        loaded = true
    }

    val currency = repo.currency
    val rows = remember(items, lookup, query) {
        val q = query.trim().lowercase()
        val list = items.map { o ->
            Triple(o, titleOf(m, o, lookup, currency), subtitleOf(m, o, lookup, currency))
        }.filter { (o, t, s) ->
            q.isEmpty() || t.lowercase().contains(q) || s.lowercase().contains(q) ||
                m.fields.any { f -> displayValue(m, f.key, o, lookup, currency).lowercase().contains(q) }
        }
        val dk = sortDesc[m.id]
        if (dk != null) list.sortedByDescending { it.first.optString(dk, "") } else list.sortedBy { it.second.lowercase() }
    }

    Column(Modifier.fillMaxSize().padding(padding)) {
        OutlinedTextField(
            value = query, onValueChange = { query = it }, singleLine = true, placeholder = { Text("Pesquisar em ${m.label}") },
            leadingIcon = { Icon(Icons.Filled.Search, null, tint = c.textMuted) },
            colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        )
        if (m.readOnlyNote != null) {
            Text(m.readOnlyNote, color = c.textMuted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
        }
        if (loaded && rows.isEmpty()) {
            EmptyState(
                if (query.isBlank()) "Sem registos" else "Nada encontrado",
                if (query.isBlank()) "Os dados aparecem aqui assim que sincronizados." else null,
            )
        }
        LazyColumn(
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(rows, key = { it.first.optString("id") }) { (o, title, sub) ->
                val id = o.optString("id")
                SgeCard(onClick = { onOpen(id) }) {
                    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(title, color = c.text, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 2)
                            if (sub.isNotBlank()) Text(sub, color = c.textMuted, fontSize = 12.sp, maxLines = 2, modifier = Modifier.padding(top = 2.dp))
                        }
                        val st = o.optString("status").ifBlank { o.optString("situacao") }
                        if (st.isNotBlank()) StatusChip(st, Modifier.padding(start = 8.dp))
                        if ("${m.collection}/$id" in pending) {
                            Icon(Icons.Filled.CloudOff, "Por enviar", tint = c.warning, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------- detalhe

@Composable
fun ModuleDetailScreen(
    repo: Repo, m: Module, id: String, padding: PaddingValues, canWrite: Boolean,
    onEdit: () -> Unit, onDeleted: () -> Unit, onOpenPdf: (String) -> Unit = {},
) {
    val c = Sge.c
    val scope = rememberCoroutineScope()
    val version by repo.version.collectAsState()
    var doc by remember(m.id, id) { mutableStateOf<JSONObject?>(null) }
    var lookup by remember(m.id) { mutableStateOf<Lookup>(emptyMap()) }
    var pending by remember(m.id, id) { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var marked by remember(m.id, id) { mutableStateOf(false) }

    LaunchedEffect(version, m.id, id) {
        lookup = loadLookup(repo, m)
        doc = repo.doc(m.collection, id)
        pending = "${m.collection}/$id" in repo.pendingKeys()
        // Notificações: abrir = marcar como lida (sincroniza com a web).
        val d = doc
        if (m.id == "notificacoes" && d != null && !d.optBoolean("lido", false) && !marked) {
            marked = true
            repo.save(m, id, JSONObject().put("lido", true).put("lido_em", java.time.Instant.now().toString()))
        }
    }

    val d = doc
    if (d == null) { EmptyState("Registo não encontrado", "Pode ter sido removido noutro dispositivo."); return }
    val currency = repo.currency

    Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(titleOf(m, d, lookup, currency), color = c.text, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            if (pending) StatusChip("Por enviar")
        }
        SgeCard {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) {
                repo.fieldsOf(m).forEachIndexed { i, f ->
                    if (d.has(f.key) && !d.isNull(f.key)) {
                        KeyValueRow(f.label, displayValue(m, f.key, d, lookup, currency))
                        if (i < repo.fieldsOf(m).lastIndex) HorizontalDivider(color = c.border)
                    }
                }
            }
        }
        if (m.id == "biblioteca") {
            var hasPdf by remember(id) { mutableStateOf(false) }
            LaunchedEffect(version, id) { hasPdf = repo.hasBookPdf(id) }
            if (hasPdf) Button(onClick = { onOpenPdf(id) }, colors = sgePrimaryButtonColors(), modifier = Modifier.fillMaxWidth().height(48.dp)) { Text("Ler PDF") }
        }
        val atts = d.optJSONArray("anexos")
        if (atts != null && atts.length() > 0) {
            val uiCtx = LocalContext.current
            SectionTitle("Anexos")
            for (i in 0 until atts.length()) {
                val a = atts.optJSONObject(i) ?: continue
                OutlinedButton(onClick = {
                    val u = a.optString("url")
                    if (u.startsWith("https://")) runCatching { uiCtx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(u))) }
                }, modifier = Modifier.fillMaxWidth()) { Text(a.optString("nome", "Anexo"), maxLines = 1) }
            }
        }
        if (canWrite) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                Button(onClick = onEdit, colors = sgePrimaryButtonColors(), modifier = Modifier.weight(1f).height(48.dp)) {
                    Icon(Icons.Filled.Edit, null); Text("  Editar")
                }
                if (repo.canDelete(m)) {
                    OutlinedButton(onClick = { confirmDelete = true }, modifier = Modifier.weight(1f).height(48.dp)) {
                        Icon(Icons.Filled.Delete, null, tint = c.danger); Text("  Apagar", color = c.danger)
                    }
                }
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Apagar registo?") },
            text = { Text("A eliminação será sincronizada com a versão web.") },
            confirmButton = {
                TextButton({ confirmDelete = false; scope.launch { repo.delete(m, id); onDeleted() } }) { Text("Apagar", color = c.danger) }
            },
            dismissButton = { TextButton({ confirmDelete = false }) { Text("Cancelar") } },
        )
    }
}

// ---------------------------------------------------------------- formulário

@Composable
fun ModuleFormScreen(
    repo: Repo, m: Module, id: String?, padding: PaddingValues,
    onDone: () -> Unit,
) {
    val c = Sge.c
    val scope = rememberCoroutineScope()
    val values = remember(m.id, id) { mutableStateMapOf<String, String>() }
    var lookup by remember(m.id) { mutableStateOf<Lookup>(emptyMap()) }
    var ready by remember(m.id, id) { mutableStateOf(false) }
    var errors by remember(m.id, id) { mutableStateOf(setOf<String>()) }
    var saving by remember { mutableStateOf(false) }
    val attachments = remember(m.id, id) { mutableStateListOf<JSONObject>() }
    var attachMsg by remember { mutableStateOf<String?>(null) }
    val formCtx = LocalContext.current
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            attachMsg = "A enviar anexo…"
            val mime = formCtx.contentResolver.getType(uri).orEmpty()
            val name = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "anexo"
            val bytes = withContext(Dispatchers.IO) { runCatching { formCtx.contentResolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull() }
            val up = if (bytes != null) repo.uploadAttachment(name, mime, bytes) else null
            if (up != null) { attachments.add(up); attachMsg = null }
            else attachMsg = "Não foi possível enviar (apenas imagem/PDF até 10 MB e é necessária ligação com sessão em tempo real)."
        }
    }

    LaunchedEffect(m.id, id) {
        lookup = loadLookup(repo, m)
        val existing = id?.let { repo.doc(m.collection, it) }
        values.clear()
        attachments.clear()
        existing?.optJSONArray("anexos")?.let { arr -> for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { attachments.add(it) } }
        for (f in repo.fieldsOf(m)) {
            val v = existing?.opt(f.key)
            values[f.key] = when {
                existing == null && f.key == "ativo" -> "true"
                v == null || v == JSONObject.NULL -> if (f.type == FT.BOOL) "false" else ""
                else -> v.toString()
            }
        }
        ready = true
    }
    if (!ready) return

    val shown = repo.fieldsOf(m).filter { (m.editOnly == null || it.key in m.editOnly) && !(m.id == "pauta_geral" && it.key in Grades.computed) }
    var formError by remember { mutableStateOf<String?>(null) }

    fun save() {
        val miss = shown.filter { it.required && values[it.key].isNullOrBlank() }.map { it.key }.toSet()
        errors = miss
        if (miss.isNotEmpty() || saving) return
        saving = true
        val out = JSONObject()
        for (f in shown) {
            val v = values[f.key].orEmpty().trim()
            when (f.type) {
                FT.BOOL -> out.put(f.key, v == "true")
                FT.NUMBER -> if (v.isNotEmpty()) {
                    val d = v.replace(',', '.').toDoubleOrNull()
                    if (d != null) { if (d == Math.floor(d) && Math.abs(d) < 1e15) out.put(f.key, d.toLong()) else out.put(f.key, d) }
                }
                else -> if (v.isNotEmpty() || id != null) out.put(f.key, v)
            }
        }
        if (m.id == "support_portal") out.put("anexos", JSONArray(attachments.toList()))
        scope.launch {
            if (m.id == "pauta_geral") {
                if (id != null) for (f in shown) if (f.type == FT.NUMBER && values[f.key].isNullOrBlank()) out.put(f.key, JSONObject.NULL)
                val err = repo.preparePauta(out, id)
                if (err != null) { formError = err; saving = false; return@launch }
            }
            repo.save(m, id, out); saving = false; onDone()
        }
    }

    Column(
        Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        for (f in shown) {
            FieldInput(f, values[f.key].orEmpty(), lookup, f.key in errors) { values[f.key] = it; errors = errors - f.key }
        }
        if (m.id == "support_portal") {
            attachments.forEachIndexed { i, a ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(a.optString("nome", "Anexo"), color = c.text, modifier = Modifier.weight(1f), maxLines = 1)
                    TextButton(onClick = { attachments.removeAt(i) }) { Text("Remover", color = c.danger) }
                }
            }
            OutlinedButton(onClick = { picker.launch("*/*") }, modifier = Modifier.fillMaxWidth()) { Text("Anexar imagem ou PDF") }
            attachMsg?.let { Text(it, color = c.textMuted, fontSize = 12.sp) }
        }
        formError?.let { Text(it, color = c.danger, fontSize = 13.sp) }
        Spacer(Modifier.height(4.dp))
        Button(onClick = { save() }, enabled = !saving, colors = sgePrimaryButtonColors(), modifier = Modifier.fillMaxWidth().height(50.dp)) {
            Text(if (id == null) "Criar" else "Guardar alterações", fontWeight = FontWeight.Bold)
        }
        Text(
            "Guardado primeiro no telemóvel e enviado para a web automaticamente (também offline).",
            color = c.textMuted, fontSize = 12.sp,
        )
    }
}

@Composable
private fun FieldInput(f: Field, value: String, lookup: Lookup, error: Boolean, onChange: (String) -> Unit) {
    val c = Sge.c
    val label = f.label + if (f.required) " *" else ""
    val ctx = LocalContext.current
    when (f.type) {
        FT.BOOL -> Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(f.label, color = c.text, modifier = Modifier.weight(1f))
            Switch(
                checked = value == "true", onCheckedChange = { onChange(if (it) "true" else "false") },
                colors = SwitchDefaults.colors(checkedTrackColor = c.accent, checkedThumbColor = c.onAccent),
            )
        }
        FT.DATE -> OutlinedTextField(
            value = value, onValueChange = onChange, label = { Text(label) }, singleLine = true, isError = error,
            placeholder = { Text("AAAA-MM-DD") },
            trailingIcon = {
                IconButton({
                    val cal = Calendar.getInstance()
                    Regex("^(\\d{4})-(\\d{2})-(\\d{2})").find(value)?.let {
                        cal.set(it.groupValues[1].toInt(), it.groupValues[2].toInt() - 1, it.groupValues[3].toInt())
                    }
                    DatePickerDialog(ctx, { _, y, mo, d -> onChange("%04d-%02d-%02d".format(y, mo + 1, d)) },
                        cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH)).show()
                }) { Icon(Icons.Filled.CalendarMonth, "Escolher data", tint = c.textMuted) }
            },
            colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
        )
        FT.SELECT -> {
            var open by remember { mutableStateOf(false) }
            Box(Modifier.fillMaxWidth()) {
                OutlinedTextField(
                    value = value, onValueChange = {}, readOnly = true, label = { Text(label) }, isError = error,
                    trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null, tint = c.textMuted) },
                    colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
                )
                Box(Modifier.matchParentSize().clickable { open = true })
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    DropdownMenuItem(text = { Text("— limpar —", color = c.textMuted) }, onClick = { onChange(""); open = false })
                    f.options.forEach { opt -> DropdownMenuItem(text = { Text(opt) }, onClick = { onChange(opt); open = false }) }
                }
            }
        }
        FT.REF -> {
            var open by remember { mutableStateOf(false) }
            val docs = lookup[f.ref].orEmpty()
            val shownName = docs[value]?.let { labelOf(it) } ?: value
            Box(Modifier.fillMaxWidth()) {
                OutlinedTextField(
                    value = shownName, onValueChange = {}, readOnly = true, label = { Text(label) }, isError = error,
                    trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null, tint = c.textMuted) },
                    colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
                )
                Box(Modifier.matchParentSize().clickable { open = true })
            }
            if (open) RefPicker(f.label, docs.values.toList(), onDismiss = { open = false }, onPick = { onChange(it); open = false })
        }
        else -> OutlinedTextField(
            value = value, onValueChange = onChange, label = { Text(label) }, isError = error,
            singleLine = f.type != FT.LONG, minLines = if (f.type == FT.LONG) 3 else 1,
            keyboardOptions = KeyboardOptions(
                keyboardType = when (f.type) {
                    FT.NUMBER -> KeyboardType.Decimal; FT.PHONE -> KeyboardType.Phone; FT.EMAIL -> KeyboardType.Email; else -> KeyboardType.Text
                }
            ),
            colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun RefPicker(title: String, docs: List<JSONObject>, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val c = Sge.c
    var q by remember { mutableStateOf("") }
    val list = remember(docs, q) {
        docs.map { it.optString("id") to labelOf(it) }
            .filter { q.isBlank() || it.second.lowercase().contains(q.trim().lowercase()) }
            .sortedBy { it.second.lowercase() }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(q, { q = it }, singleLine = true, placeholder = { Text("Pesquisar") }, colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    item { Text("— nenhum —", color = c.textMuted, modifier = Modifier.fillMaxWidth().clickable { onPick("") }.padding(vertical = 12.dp)) }
                    items(list, key = { it.first }) { (id, name) ->
                        Text(name, color = c.text, modifier = Modifier.fillMaxWidth().clickable { onPick(id) }.padding(vertical = 12.dp))
                        HorizontalDivider(color = c.border)
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onDismiss) { Text("Fechar") } },
    )
}
