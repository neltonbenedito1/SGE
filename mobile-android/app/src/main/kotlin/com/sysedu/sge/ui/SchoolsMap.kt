package com.sysedu.sge.ui

import android.preference.PreferenceManager
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.sysedu.sge.data.Repo
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.BoundingBox
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker

private data class SchoolPt(val name: String, val lat: Double, val lon: Double)

/** Mapa OpenStreetMap com a localização das escolas (campos latitude/longitude da colecção `escolas`). */
@Composable
fun SchoolsMap(repo: Repo, version: Int) {
    val ctx = LocalContext.current
    var pts by remember { mutableStateOf<List<SchoolPt>>(emptyList()) }
    LaunchedEffect(version) {
        pts = repo.docs("escolas").mapNotNull {
            val la = it.opt("latitude")?.toString()?.replace(',', '.')?.toDoubleOrNull()
            val lo = it.opt("longitude")?.toString()?.replace(',', '.')?.toDoubleOrNull()
            if (la == null || lo == null || la !in -90.0..90.0 || lo !in -180.0..180.0 || (la == 0.0 && lo == 0.0)) null
            else SchoolPt(it.optString("nome", "Escola"), la, lo)
        }
    }
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.fillMaxWidth().height(320.dp).clip(shape)) {
        AndroidView(
            modifier = Modifier.fillMaxWidth().height(320.dp),
            factory = { context ->
                Configuration.getInstance().apply {
                    load(context, PreferenceManager.getDefaultSharedPreferences(context))
                    userAgentValue = context.packageName
                }
                MapView(context).apply {
                    setTileSource(TileSourceFactory.MAPNIK)
                    setMultiTouchControls(true)
                    controller.setZoom(5.0)
                    controller.setCenter(GeoPoint(-18.67, 35.53)) // Moçambique
                }
            },
            update = { map ->
                map.overlays.clear()
                pts.forEach { p ->
                    map.overlays.add(Marker(map).apply {
                        position = GeoPoint(p.lat, p.lon)
                        title = p.name
                        setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
                    })
                }
                if (pts.size == 1) { map.controller.setZoom(15.0); map.controller.setCenter(GeoPoint(pts[0].lat, pts[0].lon)) }
                else if (pts.size > 1) map.post { map.zoomToBoundingBox(BoundingBox.fromGeoPoints(pts.map { GeoPoint(it.lat, it.lon) }), false, 80) }
                map.invalidate()
            },
            onRelease = { it.onDetach() },
        )
    }
}
