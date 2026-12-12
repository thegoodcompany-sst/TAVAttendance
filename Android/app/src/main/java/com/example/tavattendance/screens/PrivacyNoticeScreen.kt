package com.example.tavattendance.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.tavattendance.core.ErrorRetry
import com.example.tavattendance.data.models.PolicyDocument
import com.example.tavattendance.data.service.AttendanceService
import kotlinx.coroutines.CancellationException

private sealed interface NoticeState {
    data object Loading : NoticeState
    data object Failed : NoticeState
    data class Loaded(val document: PolicyDocument?) : NoticeState
}

@Composable
internal fun PrivacyNoticeScreen(onBack: () -> Unit) {
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        NoticeContent(onBack)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NoticeContent(onBack: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    val state by produceState<NoticeState>(NoticeState.Loading, attempt) {
        value = NoticeState.Loading
        value = try {
            NoticeState.Loaded(AttendanceService.fetchPrivacyNotice())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            NoticeState.Failed
        }
    }
    val currentDoc = (state as? NoticeState.Loaded)?.document

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Privacy Notice") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                }
            )
        }
    ) { padding ->
        Box(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentAlignment = Alignment.Center
        ) {
            when {
                state == NoticeState.Loading -> CircularProgressIndicator()
                state == NoticeState.Failed -> ErrorRetry(
                    message = "We couldn't load the privacy notice. Check your connection and try again.",
                    onRetry = { attempt++ },
                    modifier = Modifier.verticalScroll(rememberScrollState())
                        .semantics { liveRegion = LiveRegionMode.Polite }
                )
                currentDoc == null -> Text(
                    "No privacy notice is currently published.",
                    modifier = Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                else -> Column(
                    modifier = Modifier
                        .widthIn(max = 680.dp)
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp)
                ) {
                    Text(
                        currentDoc.title,
                        style = MaterialTheme.typography.headlineSmall,
                        modifier = Modifier.semantics { heading() }
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Version ${currentDoc.version}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(currentDoc.body, style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(32.dp))
                }
            }
        }
    }
}
