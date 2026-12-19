export async function deliveryAccepted(response: Response): Promise<boolean> {
  if (!response.ok) return false;
  try {
    await response.body?.cancel();
  } catch {
    // Discarding the receipt cannot undo an already accepted notification.
  }
  return true;
}
