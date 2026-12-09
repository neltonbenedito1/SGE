package com.sysedu.sge.ui

import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.sysedu.sge.SgeApp
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : FragmentActivity() {

    private lateinit var repo: Repo

    private var loggedIn by mutableStateOf(false)
    private var locked by mutableStateOf(false)
    private var sessionExpired by mutableStateOf(false)
    private var themeMode by mutableStateOf("dark")
    private var lockEnabled by mutableStateOf(true)
    private var lockAvailable by mutableStateOf(true)
    private var lockMessage by mutableStateOf<String?>(null)

    private var backgroundedAt = 0L
    private var promptShowing = false

    private val authenticators =
        BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Segurança: impede capturas de ecrã e miniatura nos "recentes".
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()

        repo = (application as SgeApp).repo
        loggedIn = repo.store.isLoggedIn
        themeMode = repo.store.theme
        lockEnabled = repo.store.lockEnabled
        lockAvailable = deviceLockAvailable()
        locked = loggedIn && lockEnabled && lockAvailable   // arranque a frio → exige desbloqueio

        setContent {
            SgeTheme(themeMode) {
                Box(Modifier.fillMaxSize().background(Sge.c.bg)) {
                    when {
                        !loggedIn -> LoginScreen(repo, sessionExpired) {
                            sessionExpired = false
                            loggedIn = true
                            locked = false
                        }
                        locked -> LockScreen(
                            onUnlock = { authenticate() },
                            onLogout = { doLogout() },
                            message = lockMessage,
                        )
                        else -> MainShell(
                            repo = repo,
                            themeMode = themeMode,
                            onTheme = { themeMode = it; repo.store.theme = it },
                            lockEnabled = lockEnabled,
                            onLockEnabled = { lockEnabled = it; repo.store.lockEnabled = it },
                            lockAvailable = lockAvailable,
                            onLogout = { doLogout() },
                            onSessionExpired = {
                                // mantém dados e alterações por enviar; só pede novo login
                                repo.expireSession(); sessionExpired = true; loggedIn = false
                            },
                        )
                    }
                }
            }
        }

        // Sincronização contínua enquanto o app está visível e desbloqueado:
        // alterações feitas na web chegam ao telemóvel em ~20 s.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                var round = 0
                while (true) {
                    if (loggedIn && !locked) {
                        round++
                        if (round % 4 == 1) repo.refreshPermissions()
                        val live = repo.ensureRealtime()
                        // Com sessão Firebase ativa as mudanças chegam por evento; a ronda periódica só reconcilia.
                        repo.engine.sync(full = if (live) round % 3 == 1 else round % 6 == 1)
                        delay(if (live) 120_000 else 20_000)
                    } else delay(5_000)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        lockAvailable = deviceLockAvailable()
        if (loggedIn && lockEnabled && lockAvailable && !locked && backgroundedAt > 0L) {
            val away = SystemClock.elapsedRealtime() - backgroundedAt
            if (away >= repo.store.lockTimeoutSec * 1000L) locked = true
        }
    }

    override fun onResume() {
        super.onResume()
        if (loggedIn && locked) authenticate()
    }

    override fun onStop() {
        super.onStop()
        backgroundedAt = SystemClock.elapsedRealtime()
    }

    private fun deviceLockAvailable(): Boolean =
        BiometricManager.from(this).canAuthenticate(authenticators) == BiometricManager.BIOMETRIC_SUCCESS

    /** Biometria (digital / rosto) OU código, PIN ou padrão do telemóvel. */
    private fun authenticate() {
        if (promptShowing) return
        if (!deviceLockAvailable()) {
            // Sem bloqueio de ecrã configurado no Android não há nada que exigir; avisamos no dashboard.
            lockAvailable = false
            locked = false
            return
        }
        promptShowing = true
        val prompt = BiometricPrompt(
            this, ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    promptShowing = false
                    lockMessage = null
                    locked = false
                    backgroundedAt = 0L
                    repo.triggerSync()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    promptShowing = false
                    lockMessage = if (errorCode == BiometricPrompt.ERROR_USER_CANCELED || errorCode == BiometricPrompt.ERROR_CANCELED) null else errString.toString()
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Desbloquear SysEdu SGE")
            .setSubtitle("Biometria ou código / PIN / padrão do telemóvel")
            .setAllowedAuthenticators(authenticators)
            .build()
        prompt.authenticate(info)
    }

    private fun doLogout() {
        repo.logout()
        loggedIn = false
        locked = false
        sessionExpired = false
    }
}
