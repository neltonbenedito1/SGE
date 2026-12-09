package com.sysedu.sge.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Painel super-admin: visão da plataforma (instituições, escolas no mapa) e suspensão/reactivação. */
@Composable
fun AdminScreen(repo: Repo, padding: PaddingValues) {
    val c = Sge.c
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busyId by remember { mutableStateOf<String?>(null) }

    suspend fun load() {
        val r = repo.adminOverview()
        if (r.ok) { data = r.json; error = null } else error = r.json?.optString("error")?.ifBlank { null } ?: "Não foi possível carregar o painel."
    }
    LaunchedEffect(Unit) { load() }

    Column(
        Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        error?.let { Text(it, color = c.danger) }
        val d = data ?: run { if (error == null) Text("A carregar…", color = c.textMuted); return@Column }
        val tenants = d.optJSONArray("tenants") ?: JSONArray()
        val escolas = d.optJSONArray("escolas") ?: JSONArray()
        var ativos = 0
        for (i in 0 until tenants.length()) if (tenants.getJSONObject(i).optString("status", "ativo") == "ativo") ativos++
        val pts = (0 until escolas.length()).mapNotNull {
            val e = escolas.getJSONObject(it)
            val la = e.opt("latitude")?.toString()?.replace(',', '.')?.toDoubleOrNull()
            val lo = e.opt("longitude")?.toString()?.replace(',', '.')?.toDoubleOrNull()
            if (la == null || lo == null || (la == 0.0 && lo == 0.0)) null else SchoolPt(e.optString("nome", "Escola"), la, lo)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
            StatCard("Instituições", tenants.length().toString(), Modifier.weight(1f))
            StatCard("Activas", ativos.toString(), Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
            StatCard("Suspensas", (tenants.length() - ativos).toString(), Modifier.weight(1f))
            StatCard("Escolas", escolas.length().toString(), Modifier.weight(1f))
        }
        SchoolsMapView(pts)
        for (i in 0 until tenants.length()) {
            val t = tenants.getJSONObject(i)
            val id = t.optString("id"); val st = t.optString("status", "ativo")
            SgeCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(t.optString("nome", id), color = c.text, fontWeight = FontWeight.SemiBold)
                    Text("${t.optString("tipoInstituicao").ifBlank { "—" }} · ${t.optString("email_admin").ifBlank { "sem e-mail" }}", color = c.textMuted, fontSize = 12.sp)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                        Text(if (st == "ativo") "Activa" else "Suspensa", color = if (st == "ativo") c.success else c.danger, fontSize = 13.sp)
                        OutlinedButton(enabled = busyId == null, onClick = {
                            busyId = id
                            scope.launch { repo.adminSetTenantStatus(id, if (st == "ativo") "suspenso" else "ativo"); load(); busyId = null }
                        }) { Text(if (st == "ativo") "Suspender" else "Reactivar") }
                    }
                }
            }
        }
    }
}

@Composable
fun StatCard(label: String, value: String, modifier: Modifier = Modifier) {
    val c = Sge.c
    SgeCard(modifier) {
        Column(Modifier.padding(14.dp)) {
            Text(label, color = c.textMuted, fontSize = 12.sp)
            Text(value, color = c.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
    }
}
