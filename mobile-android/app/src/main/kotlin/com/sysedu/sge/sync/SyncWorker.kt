package com.sysedu.sge.sync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.sysedu.sge.SgeApp

/** Sincronização em segundo plano (a cada 15 min e quando volta a rede com alterações pendentes). */
class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val repo = (applicationContext as SgeApp).repo
        if (!repo.store.isLoggedIn) return Result.success()
        repo.engine.sync(full = false)
        val st = repo.engine.state.value
        return if (st.pending > 0 && !st.authExpired && !st.subscriptionExpired) Result.retry() else Result.success()
    }
}
