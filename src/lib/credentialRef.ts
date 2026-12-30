/** Identifies a vault across all configured server connections. */
export interface VaultRef {
    connectionId: string;
    vaultGuid: string;
}

/**
 * Identifies a credential across all synced vaults.
 */
export interface CredentialRef extends VaultRef {
    guid: string;
}

const KEY_SEPARATOR = "::";

/** String form of a {@link CredentialRef}, for list keys, maps and ids. */
export function buildCredentialKey(ref: CredentialRef): string {
    return [ref.connectionId, ref.vaultGuid, ref.guid].join(KEY_SEPARATOR);
}

/**
 * Reverts {@link buildCredentialKey}. Reads from the end, because the connectionId contains the server url,
 * which may contain the separator itself (IPv6 hosts), while guids never do.
 */
export function parseCredentialKey(key: string): CredentialRef | null {
    const parts = key.split(KEY_SEPARATOR);
    const guid = parts.pop();
    const vaultGuid = parts.pop();
    const connectionId = parts.join(KEY_SEPARATOR);
    if (!guid || !vaultGuid || !connectionId) {
        return null;
    }
    return { connectionId, vaultGuid, guid };
}
