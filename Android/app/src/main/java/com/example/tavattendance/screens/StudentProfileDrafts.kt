package com.example.tavattendance.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.example.tavattendance.core.PdpaText
import com.example.tavattendance.data.models.ResultSubject
import kotlinx.coroutines.CancellationException
import java.time.LocalDate

internal class DraftWrite(private val unconfirmed: String, private val requireRefresh: Boolean = false) {
    var needsRefresh by mutableStateOf(false)
        private set

    fun refreshed() {
        needsRefresh = false
    }

    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    suspend fun submit(write: suspend () -> Unit, onSuccess: () -> Unit) {
        if (busy || needsRefresh) return
        busy = true
        error = null
        try {
            write()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            needsRefresh = requireRefresh
            error = unconfirmed
            return
        } finally {
            busy = false
        }
        onSuccess()
    }
}

internal class ResultDraft {
    var subject by mutableStateOf(ResultSubject.MATH)
    var examName by mutableStateOf("")
    var examDate by mutableStateOf(LocalDate.now().toString())
    var scoreText by mutableStateOf("")
    var maxScoreText by mutableStateOf("")
    val save = DraftWrite(
        "Save unconfirmed. Check the slips first. If missing, reopen Add Result Slip and tap Save.",
        requireRefresh = true
    )
}

internal class MessageDraft {
    var subject by mutableStateOf("")
    var body by mutableStateOf("")
    val hasIdentifier get() = PdpaText.containsNric(subject) || PdpaText.containsNric(body)
    val send = DraftWrite(
        "Send unconfirmed. Refresh messages and check the conversation. Tap Send again only if the message is missing.",
        requireRefresh = true
    )
}
