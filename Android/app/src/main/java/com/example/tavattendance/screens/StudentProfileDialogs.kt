package com.example.tavattendance.screens

import android.app.Application
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.tavattendance.core.TrackScreen
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.data.models.AttendanceHistoryRecord
import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.ParentMessage
import com.example.tavattendance.data.models.ResultSlip
import com.example.tavattendance.data.models.ResultSlipInputValidation
import com.example.tavattendance.data.models.ResultSubject
import com.example.tavattendance.data.service.AttendanceService
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDate
import java.util.*

@Composable
internal fun AddResultDialog(
    draft: ResultDraft,
    onCheck: () -> Unit,
    onDismiss: () -> Unit,
    onSubmit: (examName: String, examDate: String, subject: String, score: Double, maxScore: Double) -> Unit
) {
    val isSubmitting = draft.save.busy
    var localError by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = { if (!isSubmitting) onDismiss() },
        title = { Text("Add Result Slip") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Subject", style = MaterialTheme.typography.labelMedium)
                Row {
                    ResultSubject.entries.forEach { s ->
                        FilterChip(
                            enabled = !isSubmitting,
                            selected = draft.subject == s,
                            onClick = { draft.subject = s },
                            label = { Text(s.raw) },
                            modifier = Modifier.padding(end = 8.dp)
                        )
                    }
                }
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = draft.examName,
                    enabled = !isSubmitting,
                    onValueChange = { draft.examName = it },
                    label = { Text("Exam name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = draft.examDate,
                    enabled = !isSubmitting,
                    onValueChange = { draft.examDate = it },
                    label = { Text("Exam date (yyyy-MM-dd)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(8.dp))
                Row {
                    OutlinedTextField(
                        value = draft.scoreText,
                        enabled = !isSubmitting,
                        onValueChange = { draft.scoreText = it },
                        label = { Text("Score") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(Modifier.width(8.dp))
                    OutlinedTextField(
                        value = draft.maxScoreText,
                        enabled = !isSubmitting,
                        onValueChange = { draft.maxScoreText = it },
                        label = { Text("Max") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                draft.save.error?.let {
                    val guidance = if (draft.save.needsRefresh) it
                        else "Save unconfirmed. If the slip is already listed, tap Cancel. Otherwise tap Save."
                    Text(guidance, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = onCheck) { Text("Check slips") }
                }
                localError?.let {
                    Spacer(Modifier.height(8.dp))
                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !isSubmitting && !draft.save.needsRefresh,
                onClick = {
                    val score = draft.scoreText.toDoubleOrNull()
                    val maxScore = draft.maxScoreText.toDoubleOrNull()
                    val failure = ResultSlipInputValidation.validate(draft.examName, score, maxScore)
                    if (failure != null) {
                        localError = failure.message
                        return@TextButton
                    }
                    if (runCatching { LocalDate.parse(draft.examDate.trim()) }.isFailure) {
                        localError = "Enter a valid exam date (yyyy-MM-dd)."
                        return@TextButton
                    }
                    localError = null
                    onSubmit(draft.examName.trim(), draft.examDate.trim(), draft.subject.raw, score!!, maxScore!!)
                }
            ) {
                if (isSubmitting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                else Text("Save")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSubmitting) { Text("Cancel") }
        }
    )
}
