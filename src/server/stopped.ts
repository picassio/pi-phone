/**
 * A stopped call of pi-phone's own tools writes nothing (PP-649, from pi-pocket 0.34.0 #584 by Tanner Middleton). Their
 * writes go to stores outside the call's own commit (the app's sessions, groups, schedules), which a Stop does not
 * refuse: a Stop that came while the call waited (a card, a lookup) or as it started would still have them done. Each
 * such tool calls this right before it writes.
 */
export function stopped(context: { readonly abortSignal?: AbortSignal | undefined }): void {
    context.abortSignal?.throwIfAborted();
}
