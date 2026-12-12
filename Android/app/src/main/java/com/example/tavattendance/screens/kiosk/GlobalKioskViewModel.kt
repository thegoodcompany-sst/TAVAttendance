package com.example.tavattendance.screens.kiosk

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.provider.Settings.Secure
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.core.SafeLog
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskAction
import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.data.service.KioskAttendanceDataSource
import io.github.jan.supabase.auth.auth
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class GlobalKioskViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("kiosk_settings", Context.MODE_PRIVATE)

    private val _entries = MutableStateFlow<List<KioskEntry>>(emptyList())
    val entries = _entries.asStateFlow()

    private val _isLoading = MutableStateFlow(true)
    val isLoading = _isLoading.asStateFlow()

    private val _pendingIds = MutableStateFlow<Set<String>>(emptySet())
    val pendingIds = _pendingIds.asStateFlow()

    private val cardActions = KioskCardActions(::submitAction)
    internal val pendingChange = cardActions.pendingChange

    // Recreating the activity must leave the lockout in force.
    private val _lockedUntil = MutableStateFlow(prefs.getLong("locked_until", 0L))
    val lockedUntil = _lockedUntil.asStateFlow()

    // Persisted kiosk settings
    val storedPin: String get() = prefs.getString("pin", "") ?: ""

    // A configured PIN always starts locked. The persisted `locked=false` value only means an
    // admin unlocked the previous process; carrying that authorization across a cold start
    // would expose settings without a fresh PIN challenge.
    private val _isLocked = MutableStateFlow(shouldLockKioskOnStart(storedPin))
    val isLocked = _isLocked.asStateFlow()

    private val _isAdminUnlocked = MutableStateFlow(!_isLocked.value && storedPin.isEmpty())
    val isAdminUnlocked = _isAdminUnlocked.asStateFlow()

    private val _showPinUnlock = MutableStateFlow(false)
    val showPinUnlock = _showPinUnlock.asStateFlow()

    private val _showSettings = MutableStateFlow(false)
    val showSettings = _showSettings.asStateFlow()

    // SP-06: expose errors via StateFlow so the UI can display a Snackbar.
    private val _snackbarMessage = MutableStateFlow<String?>(null)
    val snackbarMessage = _snackbarMessage.asStateFlow()

    // Distinguishes "load failed" from "genuinely no classes today" so the empty state
    // doesn't lie about there being nothing scheduled.
    private val _loadError = MutableStateFlow<String?>(null)
    val loadError = _loadError.asStateFlow()

    private val _hasLoadedSuccessfully = MutableStateFlow(false)
    val hasLoadedSuccessfully = _hasLoadedSuccessfully.asStateFlow()

    // MAINT-10: derived StateFlow for isAdminMode — Compose will recompose
    // whenever isLocked or isAdminUnlocked changes.
    val isAdminMode = combine(_isAdminUnlocked, _isLocked) { adminUnlocked, locked ->
        !locked && (storedPin.isEmpty() || adminUnlocked)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, !_isLocked.value && (storedPin.isEmpty() || _isAdminUnlocked.value))

    val isOnline = callbackFlow {
        val cm = app.getSystemService(ConnectivityManager::class.java)
        if (cm == null) {
            trySend(true)
            awaitClose { }
            return@callbackFlow
        }
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(n: Network) { trySend(true) }
            override fun onLost(n: Network) { trySend(currentInternetAvailable()) }
        }
        val req = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
        cm.registerNetworkCallback(req, cb)
        trySend(currentInternetAvailable())
        awaitClose { cm.unregisterNetworkCallback(cb) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), currentInternetAvailable())

    private data class RosterScope(val ownerId: String?, val day: String)

    private fun currentScope() = RosterScope(
        SupabaseClient.client.auth.currentUserOrNull()?.id,
        KioskAttendanceDataSource.singaporeDateIso(),
    )

    private var rosterScope = currentScope()
    private var refresh = KioskRefresh()
    private var loadInFlight = false

    private fun reloadIfScopeChanged(): Boolean {
        if (rosterScope == currentScope()) return false
        loadEntries()
        return true
    }

    private val pinOperations = KioskPinOperations(
        storedPin = { storedPin },
        deviceSalt = {
            Secure.getString(getApplication<Application>().contentResolver, Secure.ANDROID_ID)
                ?: "tava-kiosk-fallback"
        },
        readLockout = {
            KioskLockoutState(
                failedAttempts = prefs.getInt("failed_attempts", 0),
                lockoutStage = prefs.getInt("lockout_stage", 0),
                lockedUntilMillis = prefs.getLong("locked_until", 0L),
            ).also { _lockedUntil.value = it.lockedUntilMillis }
        },
        persistLockout = ::persistLockoutState,
    )

    init {
        prefs.edit { putBoolean("locked", _isLocked.value) }
        loadEntries()
    }

    fun loadEntries() {
        startLoad(silent = false)
    }

    fun refreshSilent() {
        if (reloadIfScopeChanged()) return
        if (shouldSkipKioskSilentRefresh(
                pendingIds = _pendingIds.value,
                isShowingPin = _showPinUnlock.value,
                isLoadInFlight = loadInFlight,
            )
        ) return
        startLoad(silent = true)
    }

    private fun startLoad(silent: Boolean) {
        val nextScope = currentScope()
        if (nextScope != rosterScope) {
            if (nextScope.ownerId != rosterScope.ownerId) relockConfiguredKiosk()
            cardActions.dismiss()
            rosterScope = nextScope
            loadInFlight = false
            _entries.value = emptyList()
            _pendingIds.value = emptySet()
            _hasLoadedSuccessfully.value = false
        }
        if (loadInFlight) return
        loadInFlight = true
        refresh = KioskRefresh()
        val scope = rosterScope
        viewModelScope.launch {
            try {
                val hasEntries = _entries.value.isNotEmpty()
                if (shouldSetKioskLoadingIndicator(hasEntries, _hasLoadedSuccessfully.value)) {
                    _isLoading.value = true
                }
                if (!silent) _loadError.value = null
                val startMs = System.currentTimeMillis()
                val result = runCatching {
                    checkNotNull(scope.ownerId)
                    AttendanceService.fetchKioskEntries()
                }
                if (scope !== rosterScope || reloadIfScopeChanged()) return@launch
                result
                    .onSuccess { fetched ->
                        _entries.value = refresh.merge(
                            local = _entries.value,
                            remote = fetched,
                            pendingIds = _pendingIds.value,
                        )
                        cardActions.rosterChanged(_entries.value)
                        _hasLoadedSuccessfully.value = true
                        _loadError.value = null
                        Analytics.track(AnalyticsEventType.OPS, "kiosk_load", buildJsonObject {
                            put("entry_count", fetched.size)
                            put("duration_ms", System.currentTimeMillis() - startMs)
                        })
                    }
                    .onFailure { e ->
                        SafeLog.error("GlobalKioskVM", "load kiosk entries failed", e)
                        // This screen is student-facing. Backend exception text can expose table,
                        // policy, or identifier details and therefore stays in debug-only logging.
                        val msg = "Could not load the sign-in list. Please ask a staff member to retry."
                        if (!silent) {
                            _snackbarMessage.value = msg
                            if (shouldSurfaceKioskLoadError(_entries.value.isNotEmpty())) {
                                _loadError.value = msg
                            }
                        }
                    }
            } finally {
                if (scope === rosterScope) {
                    _isLoading.value = false
                    loadInFlight = false
                    if (refresh.needsReload) startLoad(silent = true)
                }
            }
        }
    }

    private fun currentInternetAvailable(): Boolean {
        val cm = getApplication<Application>().getSystemService(ConnectivityManager::class.java)
            ?: return true
        return cm.activeNetwork?.let {
            cm.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } == true
    }

    fun clearSnackbar() { _snackbarMessage.value = null }

    fun handleAction(entry: KioskEntry, action: KioskAction) {
        if (action == KioskAction.MarkPresent &&
            (reloadIfScopeChanged() || entry.studentId in _pendingIds.value || entry !in _entries.value)
        ) return
        cardActions.request(entry, action, hasAdminAuthorization())
    }

    internal fun dismissChange(change: OnTimeChange) = cardActions.dismiss(change)

    internal fun confirmChange(change: OnTimeChange) {
        if (reloadIfScopeChanged()) return
        cardActions.confirm(change, hasAdminAuthorization(), _entries.value, _pendingIds.value)
    }

    private fun submitAction(entry: KioskEntry, action: KioskAction) {
        // UI visibility is not an authorization boundary. Keep this guard at the mutation
        // entry point so stale Compose state or a future caller cannot run admin overrides
        // while the kiosk is locked.
        if (!isKioskActionAuthorized(action, hasAdminAuthorization())) return
        val scope = rosterScope
        viewModelScope.launch {
            if (scope !== rosterScope) return@launch
            runCatching { save(entry, action) }.onFailure { e ->
                if (scope !== rosterScope) return@onFailure
                SafeLog.error("GlobalKioskVM", "kiosk action failed", e)
                _snackbarMessage.value = "Sign-in failed. Please ask a staff member for help."
            }
        }
    }

    private suspend fun save(entry: KioskEntry, action: KioskAction): AttendanceStatus? {
        if (reloadIfScopeChanged() || entry !in _entries.value || entry.studentId in _pendingIds.value) return null
        if (!isKioskActionAuthorized(action, hasAdminAuthorization())) return null
        val scope = rosterScope
        _pendingIds.value += entry.studentId
        var saved: KioskEntry? = null
        try {
            saved = AttendanceService.applyKioskAttendance(checkNotNull(scope.ownerId), entry, action)
        } finally {
            if (scope === rosterScope && !reloadIfScopeChanged()) {
                _entries.value = refresh.finishSave(_entries.value, entry.studentId, saved)
                _pendingIds.value -= entry.studentId
                cardActions.rosterChanged(_entries.value)
                if (refresh.needsReload && !loadInFlight) startLoad(silent = true)
            }
        }
        return if (scope === rosterScope) saved.status else null
    }

    /**
     * QR sign-in (flag `qr_sign_in`): resolves the payload to a kiosk entry and runs
     * the exact same sign-in path as tapping the card. Returns the feedback line
     * shown in the scanner. Mirrors iOS handleScannedPayload.
     */
    suspend fun handleScannedPayload(payload: String): String {
        if (reloadIfScopeChanged()) return "Sign-in list refreshing — please try again"
        val id = AttendanceService.studentIdFromQrPayload(payload)
            ?: return "Not a student QR code"
        val entry = _entries.value.firstOrNull { it.studentId.lowercase() == id }
            ?: return "Student not found for today's classes"
        entry.closedMessage?.let { return it }
        if (entry.studentId in _pendingIds.value) return "Sign-in already in progress"
        return when (entry.status) {
            null -> {
                val status = runCatching { save(entry, KioskAction.SignIn) }.getOrNull()
                if (status != null) {
                    "${entry.fullName} — ${if (status == AttendanceStatus.late) "Late" else "On Time"}"
                } else {
                    "Sign-in failed — please try again"
                }
            }
            AttendanceStatus.absent -> {
                val suffix = when (entry.absenceInformed) {
                    true -> " (informed)"
                    false -> " (no notice)"
                    null -> ""
                }
                "${entry.fullName} — marked Absent$suffix, ask a teacher"
            }
            else -> "${entry.fullName} — already signed in"
        }
    }

    internal suspend fun changePin(pin: String?): Boolean = try {
        pinOperations.changePin(pin, canChange = { _showSettings.value && hasAdminAuthorization() }) { hash ->
            prefs.edit {
                if (hash == null) {
                    remove("pin")
                    putBoolean("locked", false)
                } else {
                    putString("pin", hash)
                }
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    fun lockKiosk() {
        if (storedPin.isEmpty()) return
        relockConfiguredKiosk()
        Analytics.track(AnalyticsEventType.OPS, "admin_lock")
    }

    /** Revokes process-local admin authorization whenever the app leaves the foreground. */
    fun relockConfiguredKiosk() {
        cardActions.dismiss()
        pinOperations.invalidate()
        _showSettings.value = false
        _showPinUnlock.value = false
        if (storedPin.isEmpty()) return
        _isAdminUnlocked.value = false
        _isLocked.value = true
        prefs.edit { putBoolean("locked", true) }
    }

    internal suspend fun tryUnlock(pin: String): KioskUnlockResult = try {
        pinOperations.tryUnlock(pin, canUnlock = { _showPinUnlock.value && hasCurrentOwner() }) { upgrade ->
            prefs.edit {
                putBoolean("locked", false)
                if (upgrade != null) putString("pin", upgrade)
            }
            _isLocked.value = false
            _isAdminUnlocked.value = true
            Analytics.track(AnalyticsEventType.OPS, "admin_unlock")
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        KioskUnlockResult.Unavailable
    }

    private fun persistLockoutState(state: KioskLockoutState) {
        check(
            prefs.edit()
                .putInt("failed_attempts", state.failedAttempts)
                .putInt("lockout_stage", state.lockoutStage)
                .putLong("locked_until", state.lockedUntilMillis)
                .commit()
        ) { "Could not persist kiosk PIN lockout state" }
        _lockedUntil.value = state.lockedUntilMillis
    }

    private fun hasCurrentOwner() = rosterScope.ownerId != null &&
        rosterScope.ownerId == SupabaseClient.client.auth.currentUserOrNull()?.id

    private fun hasAdminAuthorization(): Boolean =
        hasCurrentOwner() && !_isLocked.value && (storedPin.isEmpty() || _isAdminUnlocked.value)

    fun performAdminAction(action: () -> Unit) {
        if (hasAdminAuthorization()) action()
    }

    fun showPinUnlockDialog() {
        if (hasCurrentOwner() && storedPin.isNotEmpty() && !hasAdminAuthorization()) _showPinUnlock.value = true
    }
    fun hidePinUnlockDialog() {
        pinOperations.invalidate()
        _showPinUnlock.value = false
    }
    fun showSettingsDialog() {
        if (hasAdminAuthorization()) _showSettings.value = true
    }
    fun hideSettingsDialog() {
        pinOperations.invalidate()
        _showSettings.value = false
    }
}
