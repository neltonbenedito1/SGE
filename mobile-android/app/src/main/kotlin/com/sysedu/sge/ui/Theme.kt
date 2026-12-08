package com.sysedu.sge.ui

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.compose.foundation.shape.RoundedCornerShape

/**
 * Tokens idênticos aos de src/index.css da web (tema "Deep Hat / Liquid Glass"):
 *  - Escuro: fundo #000, cartões #0A0A0E, texto branco, destaque branco
 *  - Claro:  fundo #F8FAFC, cartões brancos, texto preto, destaque preto
 */
@Immutable
class SgeColors(
    val dark: Boolean,
    val bg: Color, val elevated: Color, val surface: Color, val surfaceHover: Color,
    val text: Color, val textSecondary: Color, val textMuted: Color,
    val border: Color, val borderStrong: Color,
    val accent: Color, val onAccent: Color,
    val success: Color, val successBg: Color,
    val warning: Color, val warningBg: Color,
    val danger: Color, val dangerBg: Color,
    val info: Color, val infoBg: Color,
    val purple: Color, val purpleBg: Color,
    val inputBg: Color,
)

private val DarkSge = SgeColors(
    dark = true,
    bg = Color(0xFF000000), elevated = Color(0xFF060608), surface = Color(0xFF0A0A0E), surfaceHover = Color(0xFF121218),
    text = Color(0xFFFFFFFF), textSecondary = Color.White.copy(alpha = 0.78f), textMuted = Color.White.copy(alpha = 0.50f),
    border = Color.White.copy(alpha = 0.09f), borderStrong = Color.White.copy(alpha = 0.18f),
    accent = Color(0xFFFFFFFF), onAccent = Color(0xFF000000),
    success = Color(0xFF22C55E), successBg = Color(0xFF22C55E).copy(alpha = 0.15f),
    warning = Color(0xFFF59E0B), warningBg = Color(0xFFF59E0B).copy(alpha = 0.15f),
    danger = Color(0xFFEF4444), dangerBg = Color(0xFFEF4444).copy(alpha = 0.15f),
    info = Color(0xFF38BDF8), infoBg = Color(0xFF38BDF8).copy(alpha = 0.15f),
    purple = Color(0xFFC084FC), purpleBg = Color(0xFFC084FC).copy(alpha = 0.15f),
    inputBg = Color.Black.copy(alpha = 0.65f),
)

private val LightSge = SgeColors(
    dark = false,
    bg = Color(0xFFF8FAFC), elevated = Color(0xFFFFFFFF), surface = Color(0xFFFFFFFF), surfaceHover = Color(0xFFF1F5F9),
    text = Color(0xFF000000), textSecondary = Color.Black.copy(alpha = 0.72f), textMuted = Color.Black.copy(alpha = 0.48f),
    border = Color.Black.copy(alpha = 0.08f), borderStrong = Color.Black.copy(alpha = 0.16f),
    accent = Color(0xFF000000), onAccent = Color(0xFFFFFFFF),
    success = Color(0xFF16A34A), successBg = Color(0xFF16A34A).copy(alpha = 0.12f),
    warning = Color(0xFFD97706), warningBg = Color(0xFFD97706).copy(alpha = 0.12f),
    danger = Color(0xFFDC2626), dangerBg = Color(0xFFDC2626).copy(alpha = 0.10f),
    info = Color(0xFF0284C7), infoBg = Color(0xFF0284C7).copy(alpha = 0.10f),
    purple = Color(0xFF9333EA), purpleBg = Color(0xFF9333EA).copy(alpha = 0.10f),
    inputBg = Color.White,
)

val LocalSge = staticCompositionLocalOf { DarkSge }

object Sge {
    val c: SgeColors @Composable get() = LocalSge.current
}

/** @param mode "dark" | "light" | "system" */
@Composable
fun SgeTheme(mode: String, content: @Composable () -> Unit) {
    val dark = when (mode) {
        "light" -> false
        "system" -> isSystemInDarkTheme()
        else -> true
    }
    val c = if (dark) DarkSge else LightSge
    val scheme = if (dark) {
        darkColorScheme(
            primary = c.accent, onPrimary = c.onAccent, background = c.bg, onBackground = c.text,
            surface = c.surface, onSurface = c.text, surfaceVariant = c.surfaceHover, onSurfaceVariant = c.textSecondary,
            outline = c.borderStrong, outlineVariant = c.border, error = c.danger, secondaryContainer = c.surfaceHover,
            onSecondaryContainer = c.text, surfaceContainer = c.surface, surfaceContainerHigh = c.surfaceHover,
        )
    } else {
        lightColorScheme(
            primary = c.accent, onPrimary = c.onAccent, background = c.bg, onBackground = c.text,
            surface = c.surface, onSurface = c.text, surfaceVariant = c.surfaceHover, onSurfaceVariant = c.textSecondary,
            outline = c.borderStrong, outlineVariant = c.border, error = c.danger, secondaryContainer = c.surfaceHover,
            onSecondaryContainer = c.text, surfaceContainer = c.surface, surfaceContainerHigh = c.surfaceHover,
        )
    }
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val w = (view.context as Activity).window
            val ctl = WindowCompat.getInsetsController(w, view)
            ctl.isAppearanceLightStatusBars = !dark
            ctl.isAppearanceLightNavigationBars = !dark
        }
    }
    val shapes = Shapes(
        extraSmall = RoundedCornerShape(8.dp), small = RoundedCornerShape(8.dp),
        medium = RoundedCornerShape(12.dp), large = RoundedCornerShape(16.dp), extraLarge = RoundedCornerShape(20.dp),
    )
    CompositionLocalProvider(LocalSge provides c) {
        MaterialTheme(colorScheme = scheme, shapes = shapes, content = content)
    }
}
