package com.example.tavattendance.screens

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.core.SafeLog
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.core.TrackScreen
import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.AttendanceStatusLabel
import com.example.tavattendance.data.models.RosterEntry
import com.example.tavattendance.data.store.syncOfflineAttendance
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.data.service.FeatureFlags
import com.example.tavattendance.data.service.KioskAttendanceDataSource
import com.example.tavattendance.data.service.SessionEndResult
import com.example.tavattendance.data.store.PendingAttendanceOwnership
import com.example.tavattendance.data.store.shouldQueueAttendanceFailure
import com.example.tavattendance.data.store.PendingAttendanceStore
import com.example.tavattendance.data.store.observedServerMarkedAt
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.ZoneId

private const val QUEUE_UNAVAILABLE = "Could not check offline marks. Reopen the register and try again."

internal enum class RosterControls { EDITABLE, DISABLED, READ_ONLY }

internal fun rosterControls(loaded: Boolean, editable: Boolean, busy: Boolean): RosterControls = when {
    !loaded -> RosterControls.DISABLED
    !editable -> RosterControls.READ_ONLY
    busy -> RosterControls.DISABLED
    else -> RosterControls.EDITABLE
}

internal fun RosterMark.readOnlyText(pending: Boolean): String {
    val label = if (status == null) "Unmarked" else AttendanceStatusLabel.rosterText(status, absenceInformed)
    return if (pending) "$label · Pending sync" else label
}

internal class SessionNotesDraft(
    private val sessionId: String,
    private val owner: PendingAttendanceOwnership.Token,
    initial: String,
) {
    var text by mutableStateOf(initial)
    var saveFailed by mutableStateOf(false)

    fun isCurrent(currentSessionId: String): Boolean = sessionId == currentSessionId && owner.isCurrent()
}

class RosterViewModel(app: Application) : AndroidViewModel(app) {
    private val pendingStore = PendingAttendanceStore(app)

    private val _roster = MutableStateFlow<List<RosterEntry>>(emptyList())
    val roster = _roster.asStateFlow()

    private val _isLoading = MutableStateFlow(true)
    val isLoading = _isLoading.asStateFlow()

    private val _isSaving = MutableStateFlow(false)
    val isSaving = _isSaving.asStateFlow()

    private val _isEndingClass = MutableStateFlow(false)
    val isEndingClass = _isEndingClass.asStateFlow()

    private val _sessionEditable = MutableStateFlow(false)
    val sessionEditable = _sessionEditable.asStateFlow()

    private val _canManageSessions = MutableStateFlow(false)
    val canManageSessions = _canManageSessions.asStateFlow()

    private val _snackbarMessage = MutableStateFlow<String?>(null)
    val snackbarMessage = _snackbarMessage.asStateFlow()

    private val _loadError = MutableStateFlow<String?>(null)
    val loadError = _loadError.asStateFlow()

    // Session notes (flag `session_notes`): current saved value + in-flight save state.
    private val _sessionNotes = MutableStateFlow<String?>(null)
    val sessionNotes = _sessionNotes.asStateFlow()

    private val _isSavingNotes = MutableStateFlow(false)
    val isSavingNotes = _isSavingNotes.asStateFlow()

    fun clearSnackbar() { _snackbarMessage.value = null }

    private val _localMarks = MutableStateFlow<Map<String, RosterMark>>(emptyMap())
    internal val localMarks = _localMarks.asStateFlow()

    private val _pending = MutableStateFlow(PendingRoster())
    internal val pending = _pending.asStateFlow()

    val isOnline: StateFlow<Boolean> = callbackFlow {
        val cm = app.getSystemService(ConnectivityManager::class.java)
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(n: Network) { trySend(true) }
            override fun onLost(n: Network) { trySend(false) }
        }
        val req = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        cm.registerNetworkCallback(req, cb)
        val current = cm.activeNetwork?.let {
            cm.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } ?: false
        trySend(current)
        awaitClose { cm.unregisterNetworkCallback(cb) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), true)

    private var sessionOwner: PendingAttendanceOwnership.Token? = null
    private var sessionId: String = ""
    private var classId = ""
    private var offlineObserver: Job? = null
    private var loading: Job? = null

    private fun currentOwnerUserId(): String? =
        SupabaseClient.client.auth.currentUserOrNull()?.id

    private fun pendingForSession(): PendingRoster {
        val records = currentOwnerUserId()?.let(pendingStore::ownerToken)?.let(pendingStore::allPending)
            ?: return PendingRoster(unavailable = true)
        return PendingRoster.forSession(sessionId, records)
    }

    fun init(sessionId: String, classId: String) {
        val sessionChanged = this.sessionId != sessionId
        this.sessionId = sessionId
        this.classId = classId
        loadRoster()
        if (sessionChanged) {
            offlineObserver?.cancel()
            offlineObserver = viewModelScope.launch {
                launch {
                    PendingAttendanceStore.revision.collect { _pending.value = pendingForSession() }
                }
                isOnline.collect { connected ->
                    if (connected) syncPending()
                }
            }
        }
    }

    internal fun startSessionNotes(): SessionNotesDraft? {
        val owner = sessionOwner ?: return null
        if (!owner.isCurrent() || !_sessionEditable.value) return null
        return SessionNotesDraft(sessionId, owner, _sessionNotes.value.orEmpty())
    }

    internal fun saveSessionNotes(draft: SessionNotesDraft, onDone: () -> Unit) {
        if (!draft.isCurrent(sessionId) || !_sessionEditable.value || _isSavingNotes.value) return
        viewModelScope.launch {
            _isSavingNotes.value = true
            val trimmed = draft.text.trim().ifEmpty { null }
            try {
                AttendanceService.updateSessionNotes(sessionId, trimmed)
                if (!draft.isCurrent(sessionId)) return@launch
                _sessionNotes.value = trimmed
                onDone()
                Analytics.track(AnalyticsEventType.TAP, "save_note", buildJsonObject { put("screen", "roster") })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SafeLog.error("Roster", "saveSessionNotes failed", e)
                draft.saveFailed = true
            } finally {
                _isSavingNotes.value = false
            }
        }
    }

    fun loadRoster() {
        if (_isSaving.value || _isEndingClass.value || loading?.isActive == true) return
        loading = viewModelScope.launch {
            _isLoading.value = true
            _loadError.value = null
            _sessionEditable.value = false
            _canManageSessions.value = false
            try {
                val owner = checkNotNull(currentOwnerUserId())
                val token = checkNotNull(pendingStore.ownerToken(owner))
                val loadingNotes = !_isSavingNotes.value
                coroutineScope {
                    val rows = async { AttendanceService.fetchRoster(sessionId) }
                    val metadata = async { checkNotNull(AttendanceService.fetchSession(sessionId)) }
                    val permissions = checkNotNull(AttendanceService.fetchClass(classId))
                    val session = metadata.await()
                    check(session.classId == permissions.id)
                    val entries = rows.await()
                    token.ensureActive()
                    sessionOwner = token
                    _pending.value = pendingForSession()
                    _roster.value = entries
                    _localMarks.value = emptyMap()
                    if (loadingNotes) _sessionNotes.value = session.notes
                    _canManageSessions.value = permissions.canManageSessions
                    _sessionEditable.value = permissions.canOperateTodaySession &&
                        session.endedAt == null && session.sessionDate == KioskAttendanceDataSource.singaporeDateIso()
                }
            } catch (e: CancellationException) {
                _loadError.value = "Register loading was interrupted."
                throw e
            } catch (e: Exception) {
                SafeLog.error("Roster", "loadRoster failed", e)
                _loadError.value = "Could not load the register, session details or class permissions."
            } finally {
                _isLoading.value = false
            }
        }
    }

    fun markAttendance(
        selectedEntry: RosterEntry,
        status: AttendanceStatus?,
        absenceInformed: Boolean? = null
    ) {
        if (_isSaving.value || _isEndingClass.value) return
        val entry = _roster.value.firstOrNull { it.studentId == selectedEntry.studentId } ?: selectedEntry
        if (!_sessionEditable.value) {
            _snackbarMessage.value = "This session is read-only."
            return
        }
        val ownerUserId = currentOwnerUserId()
        val token = ownerUserId?.let(pendingStore::ownerToken)
        if (ownerUserId == null || token == null) {
            _snackbarMessage.value = "Your session changed. Sign in again before marking attendance."
            return
        }
        _isSaving.value = true
        val flag = if (status == AttendanceStatus.absent) absenceInformed else null
        val mark = RosterMark(status, flag, status?.let { Instant.now().toString() })
        _localMarks.value = _localMarks.value + (entry.studentId to mark)

        viewModelScope.launch {
            try {
                token.ensureActive()
                if (isOnline.value) {
                    runCatching {
                        // Snapshot IDs before suspending so newer queued corrections survive.
                        val pendingMutationIds = checkNotNull(pendingStore.allPending(token))
                            .filter { it.sessionId == sessionId && it.studentId == entry.studentId }
                            .map { it.clientMutationId }.toSet()
                        token.ensureActive()
                        val markedAt = if (status == null) {
                            AttendanceService.clearAttendance(sessionId, entry.studentId)
                            null
                        } else {
                            AttendanceService.markAttendance(
                                sessionId = sessionId,
                                studentId = entry.studentId,
                                status = status,
                                absenceInformed = flag
                            ).markedAt
                        }
                        token.ensureActive()
                        if (currentOwnerUserId()?.equals(ownerUserId, ignoreCase = true) == true) {
                            if (pendingMutationIds.isNotEmpty()) {
                                pendingStore.markSynced(ownerUserId, pendingMutationIds)
                            }
                            _roster.value = _roster.value.map {
                                if (it.studentId == entry.studentId) {
                                    it.copy(status = status, markedAt = markedAt, absenceInformed = flag)
                                } else it
                            }
                        }
                    }.onFailure { error ->
                        if (error is CancellationException) throw error
                        token.ensureActive()
                        if (shouldQueueAttendanceFailure(error)) {
                            queuePending(ownerUserId, entry, status, flag, afterTransportFailure = true)
                        } else {
                            _localMarks.value = _localMarks.value - entry.studentId
                            _snackbarMessage.value = "Could not save attendance. Refresh the register and try again."
                        }
                    }
                } else {
                    queuePending(ownerUserId, entry, status, flag)
                }
            } catch (e: CancellationException) {
                _localMarks.value = _localMarks.value - entry.studentId
                throw e
            } finally {
                _isSaving.value = false
            }
        }
    }

    private fun queuePending(
        ownerUserId: String,
        entry: RosterEntry,
        status: AttendanceStatus?,
        absenceInformed: Boolean? = null,
        afterTransportFailure: Boolean = false,
    ) {
        val stillCurrent = currentOwnerUserId()?.equals(ownerUserId, ignoreCase = true) == true
        val queued = stillCurrent && pendingStore.add(
            ownerUserId = ownerUserId,
            sessionId = sessionId,
            studentId = entry.studentId,
            status = status,
            notes = null,
            absenceInformed = absenceInformed,
            observedMarkedAt = observedServerMarkedAt(entry.status, entry.markedAt),
            afterTransportFailure = afterTransportFailure,
        )
        if (!queued) {
            _localMarks.value = _localMarks.value - entry.studentId
            _snackbarMessage.value = if (stillCurrent) {
                "Could not queue this change. Check the register before retrying."
            } else {
                "Attendance was not queued because the signed-in account changed. Please retry."
            }
        }
    }

    fun markAllUnmarkedAbsent() {
        if (!_sessionEditable.value) return
        viewModelScope.launch {
            val token = currentOwnerUserId()?.let(pendingStore::ownerToken) ?: return@launch
            val pending = pendingForSession()
            if (pending.unavailable) {
                _snackbarMessage.value = QUEUE_UNAVAILABLE
                return@launch
            }
            val attendance = RosterAttendance(pending, _localMarks.value)
            for (entry in _roster.value.filter(attendance::isUnmarked)) {
                token.ensureActive()
                markAttendance(entry, AttendanceStatus.absent, absenceInformed = false)
                isSaving.first { !it }
            }
        }
    }

    fun endClass(onComplete: () -> Unit) {
        if (!_sessionEditable.value || _isSaving.value || _isEndingClass.value) return
        viewModelScope.launch {
            _isEndingClass.value = true
            try {
                when (AttendanceService.endSession(sessionId, sessionOwner, pendingStore)) {
                    SessionEndResult.ENDED -> {
                        _sessionEditable.value = false
                        onComplete()
                    }
                    SessionEndResult.PENDING -> _pending.value = pendingForSession()
                    SessionEndResult.UNAVAILABLE -> _snackbarMessage.value = QUEUE_UNAVAILABLE
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                SafeLog.error("Roster", "endClass failed", e)
                _snackbarMessage.value = "Failed to end class. Check the register and retry."
            } finally {
                _isEndingClass.value = false
            }
        }
    }

    // Syncs ALL pending records (not just this session's) — pending marks made in a session
    // that is not opened online again would otherwise never sync.
    fun syncPending() {
        viewModelScope.launch {
            val ownerUserId = currentOwnerUserId() ?: return@launch
            val token = pendingStore.ownerToken(ownerUserId) ?: return@launch
            // The initial online event must not invalidate the first roster if every replay fails.
            loading?.join()
            token.ensureActive()
            if (_isSaving.value || _isEndingClass.value) return@launch
            val pending = pendingStore.allPending(token)
            if (pending == null) {
                _pending.value = PendingRoster(unavailable = true)
                return@launch
            }
            val unsynced = pending.filterNot { it.isQuarantined }
            if (unsynced.isEmpty()) return@launch
            _isSaving.value = true
            val startMs = System.currentTimeMillis()
            val acknowledged = mutableSetOf<String>()
            try {
                syncOfflineAttendance(unsynced, ownerToken = token, send = { batch ->
                    token.ensureActive()
                    val result = AttendanceService.syncPending(batch)
                    token.ensureActive()
                    Analytics.track(AnalyticsEventType.OPS, "sync_result", buildJsonObject {
                        put("synced", result.synced)
                        put("skipped", result.skipped)
                        put("blocked_ended_session", result.blockedEndedSession)
                        put("skipped_conflict", result.skippedConflict)
                        put("pending_before", batch.size)
                        put("duration_ms", System.currentTimeMillis() - startMs)
                    })
                    // All RPC outcomes are terminal, including conflicts and ended sessions.
                    token.ensureActive()
                    check(pendingStore.markSynced(ownerUserId, batch.map { it.clientMutationId }.toSet()))
                    batch.filter { it.sessionId == sessionId }.mapTo(acknowledged) { it.studentId }
                    if (result.blockedEndedSession + result.skippedConflict > 0) {
                        _snackbarMessage.value =
                            "Attendance marks were not saved. Check the website for the current register, and use paper if you still need to record them."
                    }
                }, quarantine = { record ->
                    check(pendingStore.quarantine(ownerUserId, record.clientMutationId))
                })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                token.ensureActive()
                SafeLog.error("Roster", "syncPending failed", e)
                Analytics.track(AnalyticsEventType.OPS, "sync_failure", buildJsonObject {
                    put("message", e.javaClass.simpleName)
                    put("pending_count", unsynced.size)
                })
                _snackbarMessage.value = "Failed to sync attendance. Retry when connected."
            } finally {
                _isSaving.value = false
                if (acknowledged.isNotEmpty() && isActive && token.isCurrent()) {
                    _localMarks.value = _localMarks.value - acknowledged
                    loadRoster()
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RosterScreen(
    sessionId: String,
    sessionDate: String,
    classId: String,
    className: String,
    isAdmin: Boolean,
    onBack: () -> Unit,
    vm: RosterViewModel = viewModel()
) {
    // Live marking of today's class is `roster`; a past session opened read-only is
    // `session_detail` (mirrors iOS RosterView vs SessionDetailView).
    val todayStr = KioskAttendanceDataSource.singaporeDateIso()
    TrackScreen(if (sessionDate == todayStr) "roster" else "session_detail")
    LaunchedEffect(sessionId, classId) { vm.init(sessionId, classId) }

    val roster by vm.roster.collectAsState()
    val isLoading by vm.isLoading.collectAsState()
    val isSaving by vm.isSaving.collectAsState()
    val isOnline by vm.isOnline.collectAsState()
    val localMarks by vm.localMarks.collectAsState()
    val pending by vm.pending.collectAsState()
    val loadError by vm.loadError.collectAsState()
    val snackbarMessage by vm.snackbarMessage.collectAsState()

    val flags by FeatureFlags.flags.collectAsState()
    val sessionNotesEnabled = flags[FeatureFlags.SESSION_NOTES] == true
    val sessionNotes by vm.sessionNotes.collectAsState()
    val isSavingNotes by vm.isSavingNotes.collectAsState()
    var notesDraft by remember(sessionId, vm) { mutableStateOf<SessionNotesDraft?>(null) }

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(snackbarMessage) {
        snackbarMessage?.let { msg ->
            snackbarHostState.showSnackbar(message = msg, duration = SnackbarDuration.Long)
            vm.clearSnackbar()
        }
    }

    var selectedStudent by remember { mutableStateOf<RosterEntry?>(null) }
    var showEndConfirm by remember { mutableStateOf(false) }
    var showMarkAbsentConfirm by remember { mutableStateOf(false) }

    val isEndingClass by vm.isEndingClass.collectAsState()
    val sessionEditable by vm.sessionEditable.collectAsState()
    val canManageSessions by vm.canManageSessions.collectAsState()

    val displayDate = remember(sessionDate) { sessionDateLabel(sessionDate) }
    val zone = ZoneId.systemDefault()
    val loaded = !isLoading && loadError == null
    val controls = rosterControls(
        loaded = loaded,
        editable = sessionEditable && sessionDate == todayStr,
        busy = isSaving || isEndingClass || pending.unavailable,
    )
    val canEdit = loaded && controls != RosterControls.READ_ONLY && !pending.unavailable
    val attendance = remember(pending, localMarks) { RosterAttendance(pending, localMarks) }
    val unmarkedCount = remember(roster, attendance) { roster.count(attendance::isUnmarked) }

    if (canEdit && showMarkAbsentConfirm) {
        AlertDialog(
            onDismissRequest = { showMarkAbsentConfirm = false },
            title = { Text("Mark Remaining as Absent") },
            text = { Text("$unmarkedCount student${if (unmarkedCount == 1) "" else "s"} have no status yet. Mark them all as Absent?") },
            confirmButton = {
                TextButton(onClick = {
                    showMarkAbsentConfirm = false
                    vm.markAllUnmarkedAbsent()
                }) {
                    Text("Mark $unmarkedCount Absent", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showMarkAbsentConfirm = false }) { Text("Cancel") }
            }
        )
    }

    if (canEdit && showEndConfirm) {
        AlertDialog(
            onDismissRequest = { showEndConfirm = false },
            title = { Text("End Class") },
            text = { Text("Students can no longer be marked after the class ends. The roster remains available for review.") },
            confirmButton = {
                TextButton(enabled = pending.canEndSession && !isSaving && !isEndingClass, onClick = {
                    showEndConfirm = false
                    vm.endClass(onBack)
                }) {
                    Text("End Class", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showEndConfirm = false }) { Text("Cancel") }
            }
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text("$displayDate · $className") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (canEdit && sessionNotesEnabled) {
                        IconButton(onClick = { notesDraft = vm.startSessionNotes() }) {
                            Icon(Icons.Default.Edit, contentDescription = "Session notes")
                        }
                    }
                    if (!isOnline) {
                        Icon(
                            Icons.Default.Warning,
                            contentDescription = "Offline",
                            tint = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(end = 8.dp)
                        )
                    }
                    if (isOnline && pending.hasSyncableAttendance) {
                        IconButton(onClick = { vm.syncPending() }, enabled = !isSaving && !isLoading && !isEndingClass) {
                            Icon(Icons.Default.Refresh, contentDescription = "Sync")
                        }
                    }
                    if (canEdit && unmarkedCount > 0 && !isEndingClass) {
                        TextButton(onClick = { showMarkAbsentConfirm = true }, enabled = !isSaving) {
                            Text("Absent rest")
                        }
                    }
                    if (!canEdit) {
                        if (controls == RosterControls.READ_ONLY) Text("Read-only", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else if (isEndingClass) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(24.dp).padding(end = 8.dp),
                            strokeWidth = 2.dp
                        )
                    } else {
                        TextButton(
                            onClick = { showEndConfirm = true },
                            enabled = pending.canEndSession && !isEndingClass && !isSaving,
                            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                        ) {
                            Text("End Class")
                        }
                    }
                }
            )
        }
    ) { padding ->
        LazyColumn(modifier = Modifier.fillMaxSize().padding(padding)) {
            if (pending.unavailable) {
                item {
                    Text(QUEUE_UNAVAILABLE, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
                }
            } else if (canEdit && !pending.canEndSession && pending.hasSyncableAttendance) {
                item {
                    Text(
                        "Reconnect and tap Sync before ending class.",
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
            if (pending.hasQuarantinedAttendance) {
                item {
                    Text(
                        "Some marks on this device could not sync. Check the website register and correct those marks before ending that class or signing out.",
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
            if (isLoading) {
                item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            } else if (loadError != null) {
                item {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth().padding(16.dp)) {
                        Text(loadError!!, color = MaterialTheme.colorScheme.error)
                        Spacer(Modifier.height(8.dp))
                        Button(onClick = { vm.loadRoster() }, enabled = !isSaving) { Text("Retry") }
                    }
                }
            } else if (roster.isEmpty()) {
                item {
                    Text("No students enrolled.", modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            items(roster, key = { it.studentId }) { entry ->
                val mark = attendance.mark(entry)
                val markedAt = remember(mark.markedAt, zone) {
                    attendanceTimeLabel(mark.markedAt, zone)
                }
                RosterRow(
                    entry = entry,
                    mark = mark,
                    controls = controls,
                    isPending = entry.studentId in pending.byStudent,
                    markedAt = markedAt,
                    onStatusClick = { newStatus -> vm.markAttendance(entry, newStatus) },
                    profileEnabled = canManageSessions,
                    onTap = { selectedStudent = entry }
                )
                HorizontalDivider()
            }
        }
    }

    selectedStudent?.let { entry ->
        StudentProfileSheet(
            studentId = entry.studentId,
            fullName = entry.fullName,
            onDismiss = { selectedStudent = null },
            canManageStaffResults = isAdmin
        )
    }

    val draft = notesDraft
    if (canEdit && sessionNotesEnabled && draft != null && draft.isCurrent(sessionId)) {
        SessionNotesDialog(
            draft = draft,
            initial = sessionNotes ?: "",
            isSaving = isSavingNotes,
            onDismiss = { notesDraft = null },
            onSave = { vm.saveSessionNotes(draft) { notesDraft = null } }
        )
    }
}

@Composable
private fun SessionNotesDialog(
    draft: SessionNotesDraft,
    initial: String,
    isSaving: Boolean,
    onDismiss: () -> Unit,
    onSave: () -> Unit
) {
    val text = draft.text
    val saveFailed = draft.saveFailed

    AlertDialog(
        onDismissRequest = { if (!isSaving && text == initial) onDismiss() },
        title = { Text("Session Notes") },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { draft.text = it; draft.saveFailed = false },
                modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
                enabled = !isSaving,
                isError = saveFailed,
                supportingText = {
                    Text(
                        if (saveFailed) "Couldn’t save notes. Check your connection and try again."
                        else "Leave out NRIC and FIN numbers and other sensitive identifiers."
                    )
                },
                placeholder = { Text("Notes for this session") }
            )
        },
        confirmButton = {
            if (isSaving) {
                CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
            } else {
                TextButton(onClick = onSave, enabled = text != initial) {
                    Text(if (saveFailed) "Retry" else "Save")
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSaving) { Text("Cancel") }
        }
    )
}

@Composable
private fun RosterRow(
    entry: RosterEntry,
    mark: RosterMark,
    controls: RosterControls,
    isPending: Boolean,
    markedAt: String?,
    onStatusClick: (AttendanceStatus?) -> Unit,
    profileEnabled: Boolean,
    onTap: () -> Unit
) {
    val readOnly = controls == RosterControls.READ_ONLY
    val enabled = controls == RosterControls.EDITABLE
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .then(if (profileEnabled) Modifier.clickable { onTap() } else Modifier)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(entry.fullName, style = MaterialTheme.typography.titleMedium)
                if (isPending && !readOnly) {
                    Spacer(Modifier.width(6.dp))
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.size(8.dp)
                    ) {}
                }
            }
            if (readOnly) {
                Text(mark.readOnlyText(isPending), style = MaterialTheme.typography.bodyMedium)
            } else if (mark.status == AttendanceStatus.absent && mark.absenceInformed != null) {
                Text(
                    text = AttendanceStatusLabel.rosterText(mark.status, mark.absenceInformed),
                    style = MaterialTheme.typography.bodySmall,
                    color = statusColor(AttendanceStatus.absent)
                )
            }
            if (markedAt != null) {
                Text(
                    text = "Marked $markedAt",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        if (readOnly) return@Row
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            AttendanceStatus.entries.forEach { status ->
                val isSelected = mark.status == status
                val color = statusColor(status)
                OutlinedButton(
                    onClick = { onStatusClick(status) },
                    enabled = enabled,
                    modifier = Modifier.size(44.dp, 36.dp),
                    contentPadding = PaddingValues(0.dp),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = if (isSelected) color else Color.Transparent,
                        contentColor = if (isSelected) Color.White else color
                    ),
                    border = ButtonDefaults.outlinedButtonBorder(enabled).copy(
                        brush = androidx.compose.ui.graphics.SolidColor(if (isSelected) color else color.copy(alpha = 0.5f))
                    )
                ) {
                    Text(status.name.take(1).uppercase(), style = MaterialTheme.typography.labelMedium)
                }
            }
            OutlinedButton(
                onClick = { onStatusClick(null) },
                enabled = enabled && mark.status != null,
                modifier = Modifier.size(44.dp, 36.dp),
                contentPadding = PaddingValues(0.dp),
            ) {
                Text("—", style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

fun statusColor(status: AttendanceStatus): Color = when (status) {
    AttendanceStatus.present -> Color(0xFF34C759)
    AttendanceStatus.late -> Color(0xFFFF9500)
    AttendanceStatus.absent -> Color(0xFFFF3B30)
}
