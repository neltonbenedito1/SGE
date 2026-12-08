@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.sysedu.sge.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sysedu.sge.R
import com.sysedu.sge.data.Module
import com.sysedu.sge.data.Modules
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

sealed class Dest {
    object Home : Dest()
    object Settings : Dest()
    data class List(val moduleId: String) : Dest()
    data class Detail(val moduleId: String, val id: String) : Dest()
    data class Form(val moduleId: String, val id: String?) : Dest()
}

@Composable
fun MainShell(
    repo: Repo,
    themeMode: String, onTheme: (String) -> Unit,
    lockEnabled: Boolean, onLockEnabled: (Boolean) -> Unit,
    lockAvailable: Boolean,
    onLogout: () -> Unit, onSessionExpired: () -> Unit,
) {
    val c = Sge.c
    val scope = rememberCoroutineScope()
    var stack by remember { mutableStateOf(listOf<Dest>(Dest.Home)) }
    val cur = stack.last()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val sync by repo.engine.state.collectAsState()
    val role = repo.role
    val modules = remember(role) { Modules.visibleFor(role) }

    BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
    BackHandler(enabled = stack.size > 1 && !drawer.isOpen) { stack = stack.dropLast(1) }

    fun push(d: Dest) { stack = stack + d }
    fun root(d: Dest) { stack = if (d == Dest.Home) listOf(Dest.Home) else listOf(Dest.Home, d) }
    fun pop() { if (stack.size > 1) stack = stack.dropLast(1) }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet(drawerContainerColor = c.elevated) {
                Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
                    Image(painterResource(R.drawable.logo), null, Modifier.size(44.dp))
                    Column(Modifier.padding(start = 12.dp)) {
                        Text("SysEdu", color = c.text, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                        Text(repo.institutionName.ifBlank { repo.userName }, color = c.textMuted, fontSize = 12.sp, maxLines = 1)
                    }
                }
                HorizontalDivider(color = c.border)
                LazyColumn(Modifier.weight(1f).padding(horizontal = 8.dp, vertical = 8.dp)) {
                    item { DrawerRow("Dashboard", Icons.Filled.Dashboard, cur == Dest.Home) { scope.launch { drawer.close() }; root(Dest.Home) } }
                    items(modules, key = { it.id }) { m ->
                        DrawerRow(m.label, m.icon, (cur as? Dest.List)?.moduleId == m.id) {
                            scope.launch { drawer.close() }; root(Dest.List(m.id))
                        }
                    }
                }
                HorizontalDivider(color = c.border)
                Column(Modifier.padding(8.dp)) {
                    DrawerRow("Definições", Icons.Filled.Settings, cur == Dest.Settings) { scope.launch { drawer.close() }; root(Dest.Settings) }
                    DrawerRow("Terminar sessão", Icons.AutoMirrored.Filled.Logout, false) { scope.launch { drawer.close() }; onLogout() }
                }
            }
        },
    ) {
        val moduleOf: (String) -> Module? = { Modules.byId(it) }
        Scaffold(
            containerColor = c.bg,
            topBar = {
                TopAppBar(
                    title = {
                        val t = when (cur) {
                            is Dest.Home -> "SysEdu SGE"
                            is Dest.Settings -> "Definições"
                            is Dest.List -> moduleOf(cur.moduleId)?.label.orEmpty()
                            is Dest.Detail -> moduleOf(cur.moduleId)?.label.orEmpty()
                            is Dest.Form -> if (cur.id == null) "Novo registo" else "Editar registo"
                        }
                        Text(t, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    },
                    navigationIcon = {
                        if (cur is Dest.Home || cur is Dest.List || cur is Dest.Settings) {
                            IconButton({ scope.launch { drawer.open() } }) { Icon(Icons.Filled.Menu, "Menu") }
                        } else {
                            IconButton({ pop() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Voltar") }
                        }
                    },
                    actions = {
                        if (sync.running) CircularProgressIndicator(Modifier.size(20.dp).padding(end = 0.dp), color = c.text, strokeWidth = 2.dp)
                        else IconButton({ repo.triggerSync(full = true) }) { Icon(Icons.Filled.Refresh, "Sincronizar") }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = c.bg, titleContentColor = c.text, navigationIconContentColor = c.text, actionIconContentColor = c.text,
                    ),
                )
            },
            floatingActionButton = {
                val l = cur as? Dest.List
                val m = l?.let { moduleOf(it.moduleId) }
                if (m != null && m.canCreate && Modules.canWrite(m, role)) {
                    FloatingActionButton(onClick = { push(Dest.Form(m.id, null)) }, containerColor = c.accent, contentColor = c.onAccent) {
                        Icon(Icons.Filled.Add, "Novo")
                    }
                }
            },
        ) { padding ->
            Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
                SyncBanner(sync, repo)
                val inner = PaddingValues(bottom = padding.calculateBottomPadding())
                when (val d = cur) {
                    is Dest.Home -> HomeScreen(repo, inner, modules, lockAvailable) { root(Dest.List(it)) }
                    is Dest.Settings -> SettingsScreen(repo, inner, themeMode, onTheme, lockEnabled, onLockEnabled, lockAvailable, onLogout)
                    is Dest.List -> moduleOf(d.moduleId)?.let { m -> ModuleListScreen(repo, m, inner) { push(Dest.Detail(m.id, it)) } }
                    is Dest.Detail -> moduleOf(d.moduleId)?.let { m ->
                        ModuleDetailScreen(repo, m, d.id, inner, Modules.canWrite(m, role),
                            onEdit = { push(Dest.Form(m.id, d.id)) }, onDeleted = { pop() })
                    }
                    is Dest.Form -> moduleOf(d.moduleId)?.let { m -> ModuleFormScreen(repo, m, d.id, inner) { pop() } }
                }
            }
        }
    }

    if (sync.authExpired) {
        AlertDialog(
            onDismissRequest = {},
            title = { Text("Sessão expirada") },
            text = { Text("Inicie sessão novamente. As alterações feitas offline não serão perdidas.") },
            confirmButton = { TextButton(onSessionExpired) { Text("Iniciar sessão") } },
        )
    }
}

@Composable
private fun DrawerRow(label: String, icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    val c = Sge.c
    NavigationDrawerItem(
        label = { Text(label, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal) },
        icon = { Icon(icon, null) },
        selected = selected, onClick = onClick,
        colors = NavigationDrawerItemDefaults.colors(
            selectedContainerColor = c.surfaceHover, unselectedContainerColor = c.elevated,
            selectedTextColor = c.text, unselectedTextColor = c.textSecondary,
            selectedIconColor = c.text, unselectedIconColor = c.textMuted,
        ),
        modifier = Modifier.padding(NavigationDrawerItemDefaults.ItemPadding),
    )
}

@Composable
private fun SyncBanner(s: com.sysedu.sge.data.SyncState, repo: Repo) {
    val c = Sge.c
    val msg: String?
    val color: androidx.compose.ui.graphics.Color
    when {
        s.subscriptionExpired -> { msg = "Subscrição expirada — alterações não podem ser enviadas."; color = c.danger }
        s.offline -> { msg = "Modo offline" + if (s.pending > 0) " · ${s.pending} alteração(ões) por enviar" else ""; color = c.warning }
        s.error != null -> { msg = s.error; color = c.danger }
        s.pending > 0 -> { msg = "${s.pending} alteração(ões) por enviar…"; color = c.info }
        else -> { msg = null; color = c.info }
    }
    if (msg != null) {
        Row(Modifier.fillMaxWidth().background(color.copy(alpha = 0.15f)).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.CloudOff, null, tint = color, modifier = Modifier.size(16.dp))
            Text(msg, color = color, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp))
        }
    }
}

// ---------------------------------------------------------------- Dashboard

@Composable
fun HomeScreen(repo: Repo, padding: PaddingValues, modules: List<Module>, lockAvailable: Boolean, onOpenModule: (String) -> Unit) {
    val c = Sge.c
    val version by repo.version.collectAsState()
    val sync by repo.engine.state.collectAsState()
    var kpi by remember { mutableStateOf<Map<String, Number>>(emptyMap()) }
    LaunchedEffect(version) { kpi = repo.dashboard() }
    val role = repo.role
    val cur = repo.currency

    data class Kpi(val label: String, val value: String, val module: String?)
    val staff = role in setOf("admin", "tenant_admin", "director", "finance")
    val cards = buildList {
        val n = { k: String -> (kpi[k] ?: 0).toInt().toString() }
        val m = { k: String -> money((kpi[k] ?: 0).toDouble(), cur) }
        if (staff) {
            add(Kpi("Escolas", n("escolas"), "escolas")); add(Kpi("Docentes", n("docentes"), "docentes"))
            add(Kpi("Turmas", n("turmas"), "turmas")); add(Kpi("Estudantes", n("estudantes"), "estudantes"))
            add(Kpi("Receita paga", m("receita"), "faturas")); add(Kpi("Por receber", m("pendente"), "faturas"))
        } else if (role == "docente") {
            add(Kpi("Turmas", n("turmas"), "turmas")); add(Kpi("Estudantes", n("estudantes"), "estudantes"))
        } else {
            add(Kpi("Por pagar", m("pendente"), "faturas"))
        }
        add(Kpi("Actividades pendentes", n("atividades"), "atividades"))
        add(Kpi("Notificações por ler", n("notificacoes"), "notificacoes"))
    }.filter { it.module == null || modules.any { mm -> mm.id == it.module } }

    Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column {
            Text("Olá, ${repo.userName.substringBefore(' ').ifBlank { "bem-vindo" }}", color = c.text, fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Text(repo.institutionName.ifBlank { roleLabel(role) }, color = c.textMuted, fontSize = 13.sp)
        }
        if (repo.isSuperAdmin) {
            SgeCard { Text("Conta de plataforma: a gestão global (instituições, planos, faturação) está disponível no painel web.", color = c.textSecondary, modifier = Modifier.padding(16.dp)) }
        }
        if (!lockAvailable) {
            SgeCard { Text("Este telemóvel não tem bloqueio de ecrã. Defina um PIN, padrão ou biometria nas definições do Android para proteger os dados da escola.", color = c.warning, fontSize = 13.sp, modifier = Modifier.padding(14.dp)) }
        }
        cards.chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                pair.forEach { k ->
                    SgeCard(Modifier.weight(1f), onClick = k.module?.let { mod -> { onOpenModule(mod) } }) {
                        Column(Modifier.padding(14.dp)) {
                            Text(k.label, color = c.textMuted, fontSize = 12.sp)
                            Spacer(Modifier.height(6.dp))
                            Text(k.value, color = c.text, fontSize = 22.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                        }
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        SectionTitle("Módulos")
        modules.chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                pair.forEach { m ->
                    SgeCard(Modifier.weight(1f), onClick = { onOpenModule(m.id) }) {
                        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(m.icon, null, tint = c.textSecondary)
                            Text(m.label, color = c.text, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 10.dp), maxLines = 2)
                        }
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        if (sync.lastSyncMs > 0) {
            Text("Última sincronização: " + DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(sync.lastSyncMs)), color = c.textMuted, fontSize = 12.sp)
        }
    }
}

fun roleLabel(role: String) = when (role) {
    "admin", "tenant_admin" -> "Administrador"
    "director" -> "Director"
    "docente" -> "Docente"
    "pai" -> "Encarregado de educação"
    "estudante" -> "Estudante"
    "finance" -> "Financeiro"
    "suporte" -> "Suporte"
    "super_admin", "superadmin" -> "Super administrador"
    else -> role
}
