package com.sysedu.sge

import android.app.Application
import com.sysedu.sge.data.Repo

class SgeApp : Application() {
    val repo: Repo by lazy { Repo(this) }
}
