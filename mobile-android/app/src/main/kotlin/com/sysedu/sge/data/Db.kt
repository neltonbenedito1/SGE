package com.sysedu.sge.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** Operação pendente de envio (outbox) para o servidor. */
data class OutboxOp(
    val seq: Long,
    val col: String,
    val id: String,
    val action: String,
    val payload: String,
    val idem: String,
    val attempts: Int,
)

/**
 * Base local (SQLite) – espelho offline dos documentos do Firestore + fila de envio.
 *  - docs:   um documento JSON por linha, particionado por coleção
 *  - outbox: alterações locais ainda não confirmadas pelo servidor
 *  - meta:   marcas de água de sincronização, etc.
 */
class Db(ctx: Context) : SQLiteOpenHelper(ctx.applicationContext, "sge.db", null, 1) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE docs(col TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, updated TEXT NOT NULL DEFAULT '', PRIMARY KEY(col,id))")
        db.execSQL("CREATE INDEX idx_docs_col ON docs(col)")
        db.execSQL(
            "CREATE TABLE outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, col TEXT NOT NULL, id TEXT NOT NULL, " +
                "action TEXT NOT NULL, payload TEXT NOT NULL, idem TEXT NOT NULL, created INTEGER NOT NULL, " +
                "attempts INTEGER NOT NULL DEFAULT 0, error TEXT)"
        )
        db.execSQL("CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

    // ---------- documentos ----------

    @Synchronized
    fun docs(col: String): List<JSONObject> {
        val out = ArrayList<JSONObject>()
        readableDatabase.rawQuery("SELECT json FROM docs WHERE col=?", arrayOf(col)).use { c ->
            while (c.moveToNext()) runCatching { out.add(JSONObject(c.getString(0))) }
        }
        return out
    }

    @Synchronized
    fun doc(col: String, id: String): JSONObject? =
        readableDatabase.rawQuery("SELECT json FROM docs WHERE col=? AND id=?", arrayOf(col, id)).use { c ->
            if (c.moveToFirst()) runCatching { JSONObject(c.getString(0)) }.getOrNull() else null
        }

    @Synchronized
    fun putDoc(col: String, obj: JSONObject) {
        val id = obj.optString("id")
        if (id.isEmpty()) return
        val cv = ContentValues().apply {
            put("col", col); put("id", id); put("json", obj.toString()); put("updated", updatedOf(col, obj))
        }
        writableDatabase.insertWithOnConflict("docs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    @Synchronized
    fun putDocs(col: String, items: List<JSONObject>, skipKeys: Set<String>) {
        val w = writableDatabase
        w.beginTransaction()
        try {
            for (o in items) {
                val id = o.optString("id")
                if (id.isEmpty() || skipKeys.contains("$col/$id")) continue
                val cv = ContentValues().apply {
                    put("col", col); put("id", id); put("json", o.toString()); put("updated", updatedOf(col, o))
                }
                w.insertWithOnConflict("docs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            w.setTransactionSuccessful()
        } finally {
            w.endTransaction()
        }
    }

    @Synchronized
    fun deleteDoc(col: String, id: String) {
        writableDatabase.delete("docs", "col=? AND id=?", arrayOf(col, id))
    }

    @Synchronized
    fun ids(col: String): Set<String> {
        val s = HashSet<String>()
        readableDatabase.rawQuery("SELECT id FROM docs WHERE col=?", arrayOf(col)).use { c ->
            while (c.moveToNext()) s.add(c.getString(0))
        }
        return s
    }

    @Synchronized
    fun count(col: String): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM docs WHERE col=?", arrayOf(col)).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }

    private fun updatedOf(col: String, o: JSONObject): String =
        o.optString(if (col == "planoAulas") "updatedAt" else "updated_at", "")

    // ---------- outbox ----------

    @Synchronized
    fun enqueue(col: String, id: String, action: String, payload: JSONObject, idem: String) {
        val cv = ContentValues().apply {
            put("col", col); put("id", id); put("action", action); put("payload", payload.toString())
            put("idem", idem); put("created", System.currentTimeMillis()); put("attempts", 0)
        }
        writableDatabase.insert("outbox", null, cv)
    }

    /** Remove operações pendentes de um documento (usado ao apagar um registo ainda não enviado). */
    @Synchronized
    fun dropOutboxFor(col: String, id: String) {
        writableDatabase.delete("outbox", "col=? AND id=?", arrayOf(col, id))
    }

    @Synchronized
    fun outboxBatch(limit: Int): List<OutboxOp> {
        val out = ArrayList<OutboxOp>()
        readableDatabase.rawQuery(
            "SELECT seq,col,id,action,payload,idem,attempts FROM outbox ORDER BY seq ASC LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(OutboxOp(c.getLong(0), c.getString(1), c.getString(2), c.getString(3), c.getString(4), c.getString(5), c.getInt(6)))
            }
        }
        return out
    }

    @Synchronized
    fun outboxDelete(seq: Long) {
        writableDatabase.delete("outbox", "seq=?", arrayOf(seq.toString()))
    }

    @Synchronized
    fun outboxBump(seq: Long, error: String?) {
        writableDatabase.execSQL("UPDATE outbox SET attempts=attempts+1, error=? WHERE seq=?", arrayOf(error ?: "", seq))
    }

    @Synchronized
    fun outboxCount(): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM outbox", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    @Synchronized
    fun pendingKeys(): Set<String> {
        val s = HashSet<String>()
        readableDatabase.rawQuery("SELECT DISTINCT col, id FROM outbox", null).use { c ->
            while (c.moveToNext()) s.add(c.getString(0) + "/" + c.getString(1))
        }
        return s
    }

    // ---------- meta ----------

    @Synchronized
    fun meta(k: String): String? =
        readableDatabase.rawQuery("SELECT v FROM meta WHERE k=?", arrayOf(k)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }

    @Synchronized
    fun setMeta(k: String, v: String) {
        val cv = ContentValues().apply { put("k", k); put("v", v) }
        writableDatabase.insertWithOnConflict("meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** Apaga todos os dados locais (logout / troca de utilizador). */
    @Synchronized
    fun wipe() {
        val w = writableDatabase
        w.execSQL("DELETE FROM docs"); w.execSQL("DELETE FROM outbox"); w.execSQL("DELETE FROM meta")
    }
}
