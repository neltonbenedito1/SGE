package com.sysedu.sge.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sysedu.sge.R
import com.sysedu.sge.data.LoginResult
import com.sysedu.sge.data.Repo
import kotlinx.coroutines.launch

@Composable
fun LoginScreen(repo: Repo, sessionExpired: Boolean, onLoggedIn: () -> Unit) {
    val c = Sge.c
    val scope = rememberCoroutineScope()
    var email by remember { mutableStateOf(repo.userEmail) }
    var password by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var useToken by remember { mutableStateOf(false) }
    var showPw by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun submit() {
        if (loading) return
        error = null
        loading = true
        scope.launch {
            val r = if (useToken) repo.loginWithToken(token) else repo.loginWithPassword(email, password)
            loading = false
            when (r) {
                is LoginResult.Success -> { password = ""; token = ""; onLoggedIn() }
                is LoginResult.Failure -> error = r.message
            }
        }
    }

    Column(
        Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Spacer(Modifier.height(24.dp))
        Image(painterResource(R.drawable.logo), contentDescription = "SysEdu", modifier = Modifier.size(96.dp))
        Spacer(Modifier.height(12.dp))
        Text("SysEdu", color = c.text, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Text("Sistema de Gestão Educacional", color = c.textMuted, fontSize = 13.sp)
        Spacer(Modifier.height(28.dp))

        if (sessionExpired) {
            Text(
                "A sua sessão expirou. Inicie sessão novamente — as alterações por enviar foram mantidas.",
                color = c.warning, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(bottom = 16.dp),
            )
        }

        if (!useToken) {
            OutlinedTextField(
                value = email, onValueChange = { email = it }, label = { Text("E-mail") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = password, onValueChange = { password = it }, label = { Text("Palavra-passe") }, singleLine = true,
                visualTransformation = if (showPw) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                trailingIcon = {
                    IconButton({ showPw = !showPw }) {
                        Icon(if (showPw) Icons.Filled.VisibilityOff else Icons.Filled.Visibility, "Mostrar palavra-passe", tint = c.textMuted)
                    }
                },
                colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
            )
        } else {
            OutlinedTextField(
                value = token, onValueChange = { token = it.trim() }, label = { Text("Token de acesso mobile (syse_…)") },
                minLines = 2, colors = sgeFieldColors(), modifier = Modifier.fillMaxWidth(),
            )
            Text(
                "Gere o token na web: Definições → Token de Acesso Mobile.",
                color = c.textMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp).fillMaxWidth(),
            )
        }

        if (error != null) {
            Text(error!!, color = c.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp).fillMaxWidth())
        }
        Spacer(Modifier.height(20.dp))
        Button(
            onClick = { submit() },
            enabled = !loading && (if (useToken) token.isNotBlank() else email.isNotBlank() && password.isNotBlank()),
            colors = sgePrimaryButtonColors(), modifier = Modifier.fillMaxWidth().height(50.dp),
        ) {
            if (loading) CircularProgressIndicator(Modifier.size(20.dp), color = c.onAccent, strokeWidth = 2.dp)
            else Text("Entrar", fontWeight = FontWeight.Bold)
        }
        TextButton({ useToken = !useToken; error = null }) {
            Text(if (useToken) "Entrar com e-mail e palavra-passe" else "Entrar com token de acesso", color = c.textSecondary)
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
fun LockScreen(onUnlock: () -> Unit, onLogout: () -> Unit, message: String?) {
    val c = Sge.c
    Column(
        Modifier.fillMaxSize().systemBarsPadding().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Image(painterResource(R.drawable.logo), contentDescription = "SysEdu", modifier = Modifier.size(88.dp))
        Spacer(Modifier.height(16.dp))
        Text("Aplicação bloqueada", color = c.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Text(
            "Use a impressão digital, o rosto ou o código / PIN / padrão do seu telemóvel.",
            color = c.textMuted, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp, bottom = 24.dp),
        )
        if (message != null) Text(message, color = c.warning, fontSize = 13.sp, modifier = Modifier.padding(bottom = 12.dp), textAlign = TextAlign.Center)
        Button(onClick = onUnlock, colors = sgePrimaryButtonColors(), modifier = Modifier.fillMaxWidth().height(50.dp)) {
            Text("Desbloquear", fontWeight = FontWeight.Bold)
        }
        TextButton(onLogout) { Text("Terminar sessão", color = c.textSecondary) }
    }
}
