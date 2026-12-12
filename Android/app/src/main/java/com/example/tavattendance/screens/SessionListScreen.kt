package com.example.tavattendance.screens

import android.app.Application
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.core.SafeLog
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.core.TrackScreen
import com.example.tavattendance.data.models.Session
import com.example.tavattendance.data.models.RetrospectiveSessionRules
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.data.service.FeatureFlags
import com.example.tavattendance.data.service.KioskAttendanceDataSource
import com.example.tavattendance.data.service.SessionEndResult
import com.example.tavattendance.data.service.autoEndIfExpired
import com.example.tavattendance.data.service.startTodaySession
import com.example.tavattendance.data.store.PendingAttendanceOwnership
import com.example.tavattendance.data.store.PendingAttendanceStore
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.ZoneId

class SessionListViewModel(app: Application) : AndroidViewModel(app) {
    private val pendingStore = PendingAttendanceStore(app)
    private var owner: PendingAttendanceOwnership.Token? = null
    var endNotice by mutableStateOf<String?>(null)
        private set

    private val _sessions = MutableStateFlow<List<Session>>(emptyList())
    val sessions = _sessions.asStateFlow()

    private val _isLoading = MutableStateFlow(true)
    val isLoading = _isLoading.asStateFlow()

    private val _isStarting = MutableStateFlow(false)
    val isStarting = _isStarting.asStateFlow()

    private val _isEnding = MutableStateFlow(false)
    val isEnding = _isEnding.asStateFlow()

    private val _snackbarMessage = MutableStateFlow<String?>(null)
    val snackbarMessage = _snackbarMessage.asStateFlow()

    // Distinguishes "load failed" from "no past sessions yet" so the empty state doesn't
    // mislead when the fetch actually threw.
    private val _loadError = MutableStateFlow<String?>(null)
    val loadError = _loadError.asStateFlow()

    private val _canManageSessions = MutableStateFlow(false)
    val canManageSessions = _canManageSessions.asStateFlow()

    private val _canOperateToday = MutableStateFlow(false)
    val canOperateToday = _canOperateToday.asStateFlow()

    fun clearSnackbar() { _snackbarMessage.value = null }

    private var classId: String = ""
    private var loading: Job? = null

    fun init(classId: String) {
        this.classId = classId
        loadSessions()
    }

    fun loadSessions() {
        if (loading?.isActive == true) return
        loading = viewModelScope.launch {
            _isLoading.value = true
            _loadError.value = null
            _canManageSessions.value = false
            _canOperateToday.value = false
            endNotice = null
            owner = SupabaseClient.client.auth.currentUserOrNull()?.id?.let(pendingStore::ownerToken)
            try {
                coroutineScope {
                    val sessions = async { AttendanceService.fetchSessions(classId) }
                    val permissions = checkNotNull(AttendanceService.fetchClass(classId))
                    _sessions.value = sessions.await()
                    owner?.ensureActive()
                    try {
                        if (autoEndIfExpired(permissions, _sessions.value, end = ::endSession) == SessionEndResult.ENDED) {
                            _sessions.value = AttendanceService.fetchSessions(classId)
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        SafeLog.error("SessionList", "autoEndIfExpired failed", e)
                        _snackbarMessage.value = "Failed to auto-end class."
                        _sessions.value = AttendanceService.fetchSessions(classId)
                    }
                    _canManageSessions.value = permissions.canManageSessions
                    _canOperateToday.value = permissions.canOperateTodaySession
                }
            } catch (e: CancellationException) {
                _loadError.value = "Session loading was interrupted."
                throw e
            } catch (e: Exception) {
                SafeLog.error("SessionList", "loadSessions failed", e)
                _loadError.value = "Could not load sessions or class permissions."
            } finally {
                _isLoading.value = false
            }
        }
    }

    private suspend fun endSession(id: String): SessionEndResult {
        val result = AttendanceService.endSession(id, owner, pendingStore)
        endNotice = when (result) {
            SessionEndResult.PENDING ->
                "This class is still open. Return to Class to sync or correct pending marks before ending it."
            SessionEndResult.UNAVAILABLE ->
                "Could not check offline marks. Reopen the class and verify the register before trying again."
            SessionEndResult.ENDED -> null
        }
        return result
    }

    fun startTodayClass(onSessionReady: (Session) -> Unit) {
        if (_isStarting.value || _isEnding.value) return
        if (!_canOperateToday.value) {
            _snackbarMessage.value = "You are not assigned to today's session."
            return
        }
        viewModelScope.launch {
            _isStarting.value = true
            try {
                val session = startTodaySession(
                    classId = classId,
                    today = KioskAttendanceDataSource.singaporeDateIso(),
                    sessions = _sessions.value,
                    getOrCreate = AttendanceService::getOrCreateTodaySession,
                    start = AttendanceService::startSession,
                )
                Analytics.track(AnalyticsEventType.TAP, "start_session",
                    buildJsonObject { put("screen", "session_list") })
                onSessionReady(session)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SafeLog.error("SessionList", "startTodayClass failed", e)
                _snackbarMessage.value = "Failed to start class."
                loadSessions()
            } finally {
                _isStarting.value = false
            }
        }
    }

    fun openTodayClass(session: Session, onSessionReady: (Session) -> Unit) {
        // Navigation only needs the ID and date. The roster verifies editability on arrival.
        runCatching { onSessionReady(session) }.onFailure { e ->
            SafeLog.error("SessionList", "openTodayClass failed", e)
            _snackbarMessage.value = "Failed to open class: ${e.localizedMessage ?: e.javaClass.simpleName}"
        }
    }

    fun endTodayClass(session: Session) {
        if (!_canOperateToday.value || _isEnding.value || _isStarting.value) return
        viewModelScope.launch {
            _isEnding.value = true
            try {
                if (endSession(session.id) != SessionEndResult.ENDED) return@launch
                Analytics.track(AnalyticsEventType.TAP, "end_session",
                    buildJsonObject { put("screen", "session_list") })
                loadSessions()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SafeLog.error("SessionList", "endTodayClass failed", e)
                _snackbarMessage.value = "Failed to end class. Check the register and retry."
            } finally {
                _isEnding.value = false
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionListScreen(
    classId: String,
    className: String,
    isAdmin: Boolean,
    onSessionClick: (Session) -> Unit,
    onHistoricalSessionClick: (Session) -> Unit,
    onAddPastSession: () -> Unit,
    onManageEnrollment: () -> Unit,
    onManageTutors: () -> Unit,
    onBack: () -> Unit,
    vm: SessionListViewModel = viewModel()
) {
    TrackScreen("session_list")
    LaunchedEffect(classId) { vm.init(classId) }

    // Reload when returning from RosterScreen; skip the first ON_RESUME which fires
    // immediately on observer registration (lifecycle catch-up) since init() already loads.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        var isFirst = true
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                if (isFirst) { isFirst = false } else { vm.loadSessions() }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val sessions by vm.sessions.collectAsState()
    val isLoading by vm.isLoading.collectAsState()
    val isStarting by vm.isStarting.collectAsState()
    val isEnding by vm.isEnding.collectAsState()
    val snackbarMessage by vm.snackbarMessage.collectAsState()
    val loadError by vm.loadError.collectAsState()
    val canManageSessions by vm.canManageSessions.collectAsState()
    val canOperateToday by vm.canOperateToday.collectAsState()
    val flags by FeatureFlags.flags.collectAsState()
    val retrospectiveEnabled = flags[FeatureFlags.RETROSPECTIVE_SESSIONS] == true

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(snackbarMessage) {
        snackbarMessage?.let { msg ->
            snackbarHostState.showSnackbar(message = msg, duration = SnackbarDuration.Short)
            vm.clearSnackbar()
        }
    }

    val todayStr = KioskAttendanceDataSource.singaporeDateIso()
    val todaySession = remember(sessions, todayStr) { sessions.firstOrNull { it.sessionDate == todayStr } }
    val pastSessions = remember(sessions, todayStr) { sessions.filter { it.sessionDate != todayStr } }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(className) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (retrospectiveEnabled && canManageSessions && !isLoading && loadError == null) {
                        IconButton(onClick = onAddPastSession) {
                            Icon(Icons.Default.Add, contentDescription = "Add past session")
                        }
                    }
                    if (isAdmin) {
                        IconButton(onClick = onManageTutors) {
                            Icon(Icons.Default.Person, contentDescription = "Assign tutors")
                        }
                        IconButton(onClick = onManageEnrollment) {
                            Icon(Icons.Default.Person, contentDescription = "Manage students")
                        }
                    }
                }
            )
        }
    ) { padding ->
        if (isLoading) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (loadError != null) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                    Text(loadError!!, color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { vm.loadSessions() }) { Text("Retry") }
                }
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize().padding(padding)) {
                item {
                    TodayClassControls(
                        session = todaySession,
                        canOperateToday = canOperateToday,
                        isStarting = isStarting,
                        isEnding = isEnding,
                        endNotice = vm.endNotice,
                        onStart = { vm.startTodayClass(onSessionClick) },
                        onOpen = { session -> vm.openTodayClass(session, onSessionClick) },
                        onEnd = { session -> vm.endTodayClass(session) }
                    )
                }

                if (pastSessions.isEmpty()) {
                    item {
                        Text(
                            text = "No past sessions yet.",
                            modifier = Modifier.padding(16.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                } else {
                    item {
                        Text(
                            text = "Past Sessions",
                            style = MaterialTheme.typography.labelLarge,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    items(pastSessions, key = { it.id }) { session ->
                        ListItem(
                            headlineContent = { Text(remember(session.sessionDate) { sessionDateLabel(session.sessionDate) }) },
                            supportingContent = {
                                session.topic?.takeIf { it.isNotBlank() }?.let { Text(it) }
                            },
                            modifier = Modifier.clickable {
                                if (canManageSessions && RetrospectiveSessionRules.editorEnabled(session, retrospectiveEnabled)) {
                                    onHistoricalSessionClick(session)
                                } else {
                                    onSessionClick(session)
                                }
                            }
                        )
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

@Composable
private fun TodayClassControls(
    session: Session?,
    canOperateToday: Boolean,
    isStarting: Boolean,
    isEnding: Boolean,
    endNotice: String?,
    onStart: () -> Unit,
    onOpen: (Session) -> Unit,
    onEnd: (Session) -> Unit
) {
    val busy = isStarting || isEnding
    val zone = ZoneId.systemDefault()

    when {
        !canOperateToday -> {
            ListItem(
                headlineContent = { Text("Recent substitute access is read-only") },
                supportingContent = { Text("You are not assigned to today's session.") }
            )
        }
        session == null || session.startedAt == null -> {
            // Not yet started
            TodayActionCard(
                title = "Start Today's Class",
                subtitle = null,
                color = if (busy) MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)
                        else MaterialTheme.colorScheme.primary,
                showSpinner = isStarting,
                enabled = !busy,
                onClick = onStart
            )
        }
        session.endedAt != null -> {
            // Ended sessions are immutable; allow read-only roster review.
            val endedTime = remember(session.endedAt, zone) { attendanceTimeLabel(session.endedAt, zone) }
            TodayActionCard(
                title = "View Ended Class",
                subtitle = endedTime?.let { "Ended $it" },
                color = if (busy) MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)
                        else MaterialTheme.colorScheme.primary,
                showSpinner = isStarting,
                enabled = !busy,
                onClick = { onOpen(session) }
            )
        }
        else -> {
            // In progress — return or end
            val startedTime = remember(session.startedAt, zone) { attendanceTimeLabel(session.startedAt, zone) }
            TodayActionCard(
                title = "Return to Class",
                subtitle = startedTime?.let { "Started $it" },
                color = Color(0xFF34C759),
                showSpinner = isStarting,
                enabled = !busy,
                onClick = { onOpen(session) }
            )
            Spacer(Modifier.height(4.dp))
            if (endNotice != null) {
                Text(endNotice, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
            }
            EndClassRow(
                isEnding = isEnding,
                enabled = !busy && endNotice == null,
                onClick = { onEnd(session) }
            )
        }
    }
}

@Composable
private fun TodayActionCard(
    title: String,
    subtitle: String?,
    color: Color,
    showSpinner: Boolean,
    enabled: Boolean,
    onClick: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        colors = CardDefaults.cardColors(containerColor = color),
        onClick = { if (enabled) onClick() }
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = Color.White)
                if (subtitle != null) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = Color.White.copy(alpha = 0.85f)
                    )
                }
            }
            if (showSpinner) {
                CircularProgressIndicator(modifier = Modifier.size(24.dp), color = Color.White, strokeWidth = 2.dp)
            }
        }
    }
}

@Composable
private fun EndClassRow(isEnding: Boolean, enabled: Boolean, onClick: () -> Unit) {
    var showConfirm by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.Center
    ) {
        OutlinedButton(
            onClick = { showConfirm = true },
            enabled = enabled && !isEnding,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
            border = ButtonDefaults.outlinedButtonBorder(enabled && !isEnding).copy(
                brush = androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.error.copy(alpha = 0.5f))
            )
        ) {
            if (isEnding) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text("Ending…")
            } else {
                Text("End Class")
            }
        }
    }

    if (showConfirm) {
        AlertDialog(
            onDismissRequest = { showConfirm = false },
            title = { Text("End Class") },
            text = { Text("Students can no longer be marked after the class ends. The roster remains available for review.") },
            confirmButton = {
                TextButton(onClick = { showConfirm = false; onClick() }) {
                    Text("End Class", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showConfirm = false }) { Text("Cancel") }
            }
        )
    }
}
