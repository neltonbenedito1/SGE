@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.sysedu.sge.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sysedu.sge.BuildConfig
import com.sysedu.sge.data.Repo

@Composable
fun SettingsScreen(
    repo: Repo, padding: PaddingValues,
    themeMode: String, onTheme: (String) -> Unit,
    lockEnabled: Boolean, onLockEnabled: (Boolean) -> Unit,
    lockAvailable: Boolean, onLogout: () -> Unit,
) {
    val c = Sge.c
    val sync by repo.engine.state.collectAsState()
    var timeout by remember { mutableStateOf(repo.store.lockTimeoutSec) }
    var confirmLogout by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        SectionTitle("Conta")
        SgeCard {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) {
                KeyValueRow("Nome", repo.userName)
                KeyValueRow("E-mail", repo.userEmail)
                KeyValueRow("Perfil", roleLabel(repo.role))
                KeyValueRow("Instituição", repo.institutionName)
            }
        }

        SectionTitle("Aparência")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("dark" to "Escuro", "light" to "Claro", "system" to "Sistema").forEach { (k, label) ->
                FilterChip(
                    selected = themeMode == k, onClick = { onTheme(k) }, label = { Text(label) },
                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = c.accent, selectedLabelColor = c.onAccent),
                )
            }
        }

        SectionTitle("Segurança")
        SgeCard {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Bloqueio da aplicação", color = c.text, fontWeight = FontWeight.SemiBold)
                        Text("Pede biometria ou o código / PIN / padrão do telemóvel ao abrir.", color = c.textMuted, fontSize = 12.sp)
                    }
                    Switch(
                        checked = lockEnabled && lockAvailable, onCheckedChange = onLockEnabled, enabled = lockAvailable,
                        colors = SwitchDefaults.colors(checkedTrackColor = c.accent, checkedThumbColor = c.onAccent),
                    )
                }
                if (!lockAvailable) Text("Defina um bloqueio de ecrã no Android para ativar esta opção.", color = c.warning, fontSize = 12.sp)
                if (lockEnabled && lockAvailable) {
                    Text("Bloquear após estar em segundo plano:", color = c.textSecondary, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(0 to "Já", 30 to "30 s", 60 to "1 min", 300 to "5 min").forEach { (s, label) ->
                            FilterChip(
                                selected = timeout == s, onClick = { timeout = s; repo.store.lockTimeoutSec = s }, label = { Text(label) },
                                colors = FilterChipDefaults.filterChipColors(selectedContainerColor = c.accent, selectedLabelColor = c.onAccent),
                            )
                        }
                    }
                }
            }
        }

        SectionTitle("Sincronização")
        SgeCard {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) {
                KeyValueRow("Estado", when {
                    sync.running -> "A sincronizar…"
                    sync.offline -> "Offline"
                    sync.error != null -> "Erro: ${sync.error}"
                    else -> "Em sintonia com a web"
                })
                KeyValueRow("Por enviar", sync.pending.toString())
                KeyValueRow("Última sincronização", if (sync.lastSyncMs > 0) java.text.DateFormat.getDateTimeInstance().format(java.util.Date(sync.lastSyncMs)) else "—")
                val rej = repo.db.meta("last_rejected")
                if (!rej.isNullOrBlank()) KeyValueRow("Última rejeição", rej)
            }
        }
        Button(onClick = { repo.triggerSync(full = true) }, colors = sgePrimaryButtonColors(), modifier = Modifier.fillMaxWidth().height(48.dp)) {
            Text("Sincronizar agora", fontWeight = FontWeight.Bold)
        }

        OutlinedButton(onClick = { confirmLogout = true }, modifier = Modifier.fillMaxWidth().height(48.dp)) {
            Text("Terminar sessão", color = c.danger)
        }
        Text("SysEdu SGE · v${BuildConfig.VERSION_NAME}", color = c.textMuted, fontSize = 12.sp)
    }

    if (confirmLogout) {
        AlertDialog(
            onDismissRequest = { confirmLogout = false },
            title = { Text("Terminar sessão?") },
            text = {
                Text(
                    if (sync.pending > 0) "Existem ${sync.pending} alteração(ões) ainda não enviadas. Ao sair serão perdidas. Ligue-se à internet e sincronize primeiro."
                    else "Os dados guardados neste telemóvel serão apagados."
                )
            },
            confirmButton = { TextButton({ confirmLogout = false; onLogout() }) { Text("Terminar", color = c.danger) } },
            dismissButton = { TextButton({ confirmLogout = false }) { Text("Cancelar") } },
        )
    }
}
