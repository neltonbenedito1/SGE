package com.sysedu.sge.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonColors

/** Cartão "Liquid Glass" da web: fundo de superfície, borda fina, raio 16. */
@Composable
fun SgeCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = Sge.c
    val shape = RoundedCornerShape(16.dp)
    var m = modifier.fillMaxWidth().clip(shape).background(c.surface).border(1.dp, c.border, shape)
    if (onClick != null) m = m.clickable(onClick = onClick)
    Column(m, content = content)
}

/** Etiqueta de estado (equivalente ao StatusBadge da web). */
@Composable
fun StatusChip(text: String, modifier: Modifier = Modifier) {
    val c = Sge.c
    val t = text.lowercase()
    val (fg, bg) = when {
        listOf("pago", "aprovado", "conclu", "finalizada", "presente", "lecionado", "activo", "ativo", "sim").any { t.startsWith(it) } -> c.success to c.successBg
        listOf("atras", "reprov", "rejeit", "ausente", "crítico", "critico", "urgente", "alta", "suspens").any { t.startsWith(it) } -> c.danger to c.dangerBg
        listOf("pendente", "solicit", "análise", "analise", "em progresso", "atrasado", "justific", "normal", "médio", "medio").any { t.startsWith(it) } -> c.warning to c.warningBg
        else -> c.info to c.infoBg
    }
    Box(modifier.clip(RoundedCornerShape(999.dp)).background(bg).padding(horizontal = 10.dp, vertical = 3.dp)) {
        Text(text, color = fg, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text.uppercase(), modifier = modifier, color = Sge.c.textMuted, fontSize = 11.sp,
        fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp,
    )
}

@Composable
fun EmptyState(title: String, subtitle: String? = null, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, color = Sge.c.text, fontWeight = FontWeight.SemiBold)
        if (subtitle != null) Text(subtitle, color = Sge.c.textMuted, fontSize = 13.sp)
    }
}

@Composable
fun sgeFieldColors(): TextFieldColors {
    val c = Sge.c
    return OutlinedTextFieldDefaults.colors(
        focusedTextColor = c.text, unfocusedTextColor = c.text,
        focusedBorderColor = c.accent, unfocusedBorderColor = c.borderStrong,
        focusedLabelColor = c.textSecondary, unfocusedLabelColor = c.textMuted,
        cursorColor = c.accent,
        focusedContainerColor = c.inputBg, unfocusedContainerColor = c.inputBg,
        disabledTextColor = c.text, disabledBorderColor = c.borderStrong, disabledLabelColor = c.textMuted,
        disabledContainerColor = c.inputBg,
    )
}

@Composable
fun sgePrimaryButtonColors(): ButtonColors {
    val c = Sge.c
    return ButtonDefaults.buttonColors(
        containerColor = c.accent, contentColor = c.onAccent,
        disabledContainerColor = c.accent.copy(alpha = 0.35f), disabledContentColor = c.onAccent.copy(alpha = 0.6f),
    )
}

@Composable
fun KeyValueRow(label: String, value: String, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, color = Sge.c.textMuted, fontSize = 13.sp, modifier = Modifier.weight(0.42f))
        Text(value.ifBlank { "—" }, color = Sge.c.text, fontSize = 14.sp, modifier = Modifier.weight(0.58f))
    }
}
