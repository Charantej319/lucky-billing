export interface ImageCleanupPlan {
  deletePaths: string[];
  nextFormPath: string;
}

/**
 * Pure helper deciding which storage objects to delete and what form path to
 * keep after a catalogue form saves, cancels, or fails to save.
 *
 * Rules:
 * - On `saved`: delete any newly uploaded files that were superseded before save,
 *   and delete the previously saved DB image ONLY if the saved record now
 *   points somewhere else (replaced or removed).
 * - On `cancelled` or `failed`: NEVER delete the previously saved DB image;
 *   delete every newly uploaded file from this edit session and restore the
 *   form path to `savedPath`.
 */
export function planImageCleanup(params: {
  savedPath: string;
  finalPath: string;
  pendingUploads: string[];
  outcome: 'saved' | 'cancelled' | 'failed';
}): ImageCleanupPlan {
  const saved = params.savedPath.trim();
  const finalP = params.finalPath.trim();
  const uniquePending = Array.from(
    new Set(params.pendingUploads.map((p) => p.trim()).filter(Boolean)),
  );

  if (params.outcome === 'saved') {
    const deletePaths = uniquePending.filter((p) => p !== finalP);
    if (saved && saved !== finalP && !deletePaths.includes(saved)) {
      deletePaths.push(saved);
    }
    return { deletePaths, nextFormPath: finalP };
  }

  // cancelled or failed: keep saved DB image, delete all newly uploaded files
  const deletePaths = uniquePending.filter((p) => p !== saved);
  return { deletePaths, nextFormPath: saved };
}
