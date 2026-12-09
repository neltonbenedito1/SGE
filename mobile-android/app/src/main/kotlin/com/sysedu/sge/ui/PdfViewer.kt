package com.sysedu.sge.ui

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Leitor de PDF da biblioteca (PdfRenderer nativo, sem bibliotecas externas). O ecrã é protegido por FLAG_SECURE. */
@Composable
fun PdfViewerScreen(repo: Repo, livroId: String, padding: PaddingValues) {
    val c = Sge.c
    val ctx = LocalContext.current
    var state by remember { mutableStateOf<String?>("A preparar o PDF…") }
    var renderer by remember { mutableStateOf<PdfRenderer?>(null) }
    var pfd by remember { mutableStateOf<ParcelFileDescriptor?>(null) }
    val lock = remember { Mutex() }
    val density = ctx.resources.displayMetrics.widthPixels

    LaunchedEffect(livroId) {
        val f = repo.bookPdfFile(livroId)
        if (f == null) { state = "Este livro não tem PDF disponível ou o ficheiro não pôde ser aberto."; return@LaunchedEffect }
        try {
            val d = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
            pfd = d; renderer = PdfRenderer(d); state = null
        } catch (e: Exception) { state = "PDF inválido ou corrompido." }
    }
    DisposableEffect(Unit) { onDispose { runCatching { renderer?.close(); pfd?.close() } } }

    val r = renderer
    if (r == null) { Box(Modifier.fillMaxSize().padding(padding).padding(16.dp), Alignment.Center) { Text(state.orEmpty(), color = c.textMuted) }; return }
    LazyColumn(Modifier.fillMaxSize().padding(padding), verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(8.dp)) {
        itemsIndexed(List(r.pageCount) { it }) { _, i ->
            var bmp by remember(i) { mutableStateOf<Bitmap?>(null) }
            LaunchedEffect(i) {
                bmp = withContext(Dispatchers.Default) {
                    lock.withLock {
                        runCatching {
                            r.openPage(i).use { p ->
                                val w = density; val h = (w.toFloat() * p.height / p.width).toInt()
                                Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { b -> b.eraseColor(Color.WHITE); p.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
                            }
                        }.getOrNull()
                    }
                }
            }
            bmp?.let { Image(it.asImageBitmap(), "Página ${i + 1}", Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth) }
                ?: Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Text("Página ${i + 1}…", color = c.textMuted) }
        }
    }
}
