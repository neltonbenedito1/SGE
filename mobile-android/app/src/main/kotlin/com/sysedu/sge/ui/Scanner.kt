package com.sysedu.sge.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.sysedu.sge.data.Attendance
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

/** Leitor de QR de crachá/presença (CameraX + ML Kit) — regista a presença com as regras da web. */
@Composable
fun ScannerScreen(repo: Repo, padding: PaddingValues) {
    val c = Sge.c
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    var granted by remember { mutableStateOf(ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    var result by remember { mutableStateOf<Attendance.Result?>(null) }
    var busy by remember { mutableStateOf(false) }
    var last by remember { mutableStateOf("" to 0L) }

    LaunchedEffect(Unit) { if (!granted) launcher.launch(Manifest.permission.CAMERA) }
    LaunchedEffect(result) { if (result != null) { delay(3500); result = null } }

    Column(Modifier.fillMaxSize().padding(padding).padding(16.dp)) {
        if (!granted) {
            Text("É necessária a permissão da câmara para ler os crachás.", color = c.text)
            Button(onClick = { launcher.launch(Manifest.permission.CAMERA) }, colors = sgePrimaryButtonColors(), modifier = Modifier.padding(top = 12.dp)) { Text("Permitir câmara") }
            return@Column
        }
        Box(Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(16.dp)).background(c.surface)) {
            val executor = remember { Executors.newSingleThreadExecutor() }
            val scanner = remember {
                BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build())
            }
            DisposableEffect(Unit) { onDispose { executor.shutdown(); scanner.close() } }
            AndroidView(modifier = Modifier.fillMaxSize(), factory = { context ->
                val view = PreviewView(context)
                val future = ProcessCameraProvider.getInstance(context)
                future.addListener({
                    val provider = future.get()
                    val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
                    val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                    analysis.setAnalyzer(executor) { proxy ->
                        val media = proxy.image
                        if (media == null) { proxy.close(); return@setAnalyzer }
                        scanner.process(InputImage.fromMediaImage(media, proxy.imageInfo.rotationDegrees))
                            .addOnSuccessListener { codes ->
                                val txt = codes.firstOrNull()?.rawValue
                                val now = System.currentTimeMillis()
                                if (txt != null && !busy && !(txt == last.first && now - last.second < 5000)) {
                                    busy = true; last = txt to now
                                    scope.launch {
                                        result = runCatching { Attendance.process(repo, txt) }.getOrElse { Attendance.Result(false, it.message ?: "Erro ao processar o QR.") }
                                        busy = false
                                    }
                                }
                            }
                            .addOnCompleteListener { proxy.close() }
                    }
                    runCatching {
                        provider.unbindAll()
                        provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
                    }
                }, ContextCompat.getMainExecutor(context))
                view
            })
        }
        val r = result
        Text(
            r?.message ?: "Aponte a câmara ao QR do crachá do estudante ou docente.",
            color = when { r == null -> c.textMuted; r.ok -> c.success; else -> c.danger },
            fontSize = 15.sp, modifier = Modifier.padding(top = 14.dp),
        )
    }
}
