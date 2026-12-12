package com.example.tavattendance.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import com.example.tavattendance.auth.AccountMenu
import com.example.tavattendance.auth.AuthViewModel
import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.data.models.Dismissal
import com.example.tavattendance.data.models.Student
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.data.service.FeatureFlags
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal object ParentDismissalVisibility {
    fun visible(
        pushNotificationsEnabled: Boolean,
        dismissals: List<Dismissal>,
        confirmed: Set<String> = emptySet(),
    ): List<Dismissal> {
        if (!pushNotificationsEnabled) return emptyList()
        return AttendanceService.awaitingSafelyHome(dismissals).filterNot { it.id in confirmed }
    }
}

// Each request has its own lifetime. Only a successful empty response means no linked children.
internal class ParentDashboardRows<T> {
    var rows by mutableStateOf<List<T>?>(null)
        private set
    var failed by mutableStateOf(false)
        private set
    private var revision = 0

    suspend fun load(isCurrent: () -> Boolean, fetch: suspend () -> List<T>) {
        currentCoroutineContext().ensureActive()
        if (!isCurrent()) return
        val request = ++revision
        rows = null
        failed = false
        val result = try {
            fetch()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
        currentCoroutineContext().ensureActive()
        if (revision != request || !isCurrent()) return
        rows = result
        failed = result == null
    }
}

private fun AuthViewModel.isCurrentParent(owner: String?): Boolean =
    owner != null && currentProfile.value?.takeIf { it.role == "parent" }?.id == owner &&
        SupabaseClient.client.auth.currentUserOrNull()?.id == owner &&
        FeatureFlags.isEnabled(FeatureFlags.PARENT_PORTAL)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ParentDashboardScreen(authViewModel: AuthViewModel) {
    val flags by FeatureFlags.flags.collectAsState()
    val profile by authViewModel.currentProfile.collectAsState()
    val owner = profile?.takeIf { it.role == "parent" }?.id
    val portalEnabled = owner != null && flags[FeatureFlags.PARENT_PORTAL] == true
    val pushEnabled = portalEnabled && flags[FeatureFlags.PUSH_NOTIFICATIONS] == true

    // Keep account data scoped to this composition, including the selected child's sheet.
    val childrenRequest = remember(owner, portalEnabled) { ParentDashboardRows<Student>() }
    val dismissals = remember(owner, pushEnabled) { ParentDashboardRows<Dismissal>() }
    var selectedChild by remember(owner, portalEnabled) { mutableStateOf<Student?>(null) }
    var confirmed by remember(owner, portalEnabled) { mutableStateOf(emptySet<String>()) }
    var saving by remember(owner, portalEnabled) { mutableStateOf(emptySet<String>()) }
    var confirmationFailed by remember(owner, pushEnabled) { mutableStateOf(false) }
    var childrenRetry by remember { mutableIntStateOf(0) }
    var dismissalsRetry by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    fun currentParent() = authViewModel.isCurrentParent(owner)

    fun canConfirm() = currentParent() && FeatureFlags.isEnabled(FeatureFlags.PUSH_NOTIFICATIONS)

    LaunchedEffect(childrenRequest, childrenRetry) {
        if (portalEnabled) childrenRequest.load(::currentParent, AttendanceService::fetchParentChildren)
    }
    LaunchedEffect(dismissals, childrenRetry, dismissalsRetry) {
        if (pushEnabled) dismissals.load(::canConfirm, AttendanceService::fetchTodayDismissals)
    }

    fun markSafelyHome(id: String) {
        if (id in saving || id in confirmed || !canConfirm()) return
        saving += id
        scope.launch {
            try {
                if (!canConfirm()) return@launch
                AttendanceService.markSafelyHome(id)
                currentCoroutineContext().ensureActive()
                // A refresh may have read the row before this once-only confirmation.
                if (canConfirm()) confirmed += id
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                if (canConfirm()) confirmationFailed = true
            } finally {
                saving -= id
            }
        }
    }

    val children = childrenRequest.rows.orEmpty()
    // Dismissal pushes (flag push_notifications) need POST_NOTIFICATIONS on API 33+.
    val notifPermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {}
    LaunchedEffect(pushEnabled) {
        if (pushEnabled && android.os.Build.VERSION.SDK_INT >= 33) {
            notifPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (portalEnabled) "My Children" else "TAVA Attendance") },
                actions = {
                    AccountMenu(onSignOut = { authViewModel.signOut() })
                }
            )
        }
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                !portalEnabled -> CenteredMessage(
                    title = "Coming Soon",
                    body = "Your child's attendance history is being prepared. You'll be able to view it here soon."
                )
                childrenRequest.failed -> Column(
                    modifier = Modifier.align(Alignment.Center).padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text(
                        "We couldn't load your children's information. Please check your connection and try again.",
                        textAlign = TextAlign.Center,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { childrenRetry++ }) { Text("Retry") }
                }
                childrenRequest.rows == null -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                children.isEmpty() -> CenteredMessage(
                    title = "No Children Linked",
                    body = "No students are linked to your account yet. Please contact the centre."
                )
                else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                    if (pushEnabled) {
                        if (dismissals.failed) {
                            item {
                                ListItem(
                                    headlineContent = { Text("Couldn’t load today’s dismissals.") },
                                    trailingContent = {
                                        TextButton(onClick = { dismissalsRetry++ }) { Text("Retry") }
                                    }
                                )
                            }
                        } else if (dismissals.rows == null) {
                            item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                        }
                        val pending = ParentDismissalVisibility.visible(pushEnabled, dismissals.rows.orEmpty(), confirmed)
                        items(pending, key = { "dismissal-${it.id}" }) { dismissal ->
                            SafelyHomeCard(
                                dismissal = dismissal,
                                childName = children.firstOrNull { it.id == dismissal.studentId }?.fullName
                                    ?: "Your child",
                                saving = dismissal.id in saving,
                                onConfirm = { markSafelyHome(dismissal.id) }
                            )
                        }
                    }
                    items(children, key = { it.id }) { child ->
                        ListItem(
                            headlineContent = { Text(child.fullName) },
                            supportingContent = child.yearOfStudy?.let { { Text(it) } },
                            trailingContent = {
                                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
                            },
                            modifier = Modifier.clickable { selectedChild = child }
                        )
                        HorizontalDivider()
                    }
                }
            }
        }
    }

    if (confirmationFailed) {
        AlertDialog(
            onDismissRequest = { confirmationFailed = false },
            text = { Text("Couldn’t confirm safely home. Please try again.") },
            confirmButton = { TextButton(onClick = { confirmationFailed = false }) { Text("OK") } }
        )
    }

    selectedChild?.let { child ->
        StudentProfileSheet(
            studentId = child.id,
            fullName = child.fullName,
            onDismiss = { selectedChild = null },
            isParentMode = true
        )
    }
}

@Composable
private fun SafelyHomeCard(dismissal: Dismissal, childName: String, saving: Boolean, onConfirm: () -> Unit) {
    val time = dismissal.dismissedAt?.let {
        runCatching {
            java.time.OffsetDateTime.parse(it)
                .atZoneSameInstant(java.time.ZoneId.systemDefault())
                .format(java.time.format.DateTimeFormatter.ofPattern("h:mm a"))
        }.getOrNull()
    }
    Card(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                if (time != null) "$childName was dismissed at $time."
                else "$childName was dismissed today.",
                style = MaterialTheme.typography.bodyMedium
            )
            Spacer(Modifier.height(12.dp))
            Button(onClick = onConfirm, enabled = !saving) { Text("Mark safely home") }
        }
    }
}

@Composable
private fun BoxScope.CenteredMessage(title: String, body: String) {
    Column(
        modifier = Modifier.align(Alignment.Center).padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        Text(
            body,
            textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
