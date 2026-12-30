import SyncedVaultService, {
    type LoadVaultFailure,
    type SyncedVaultInfo,
    type VaultSelection
} from "~/services/SyncedVaultService";
import { buildCredentialKey, type CredentialRef, type VaultRef } from "~/lib/credentialRef";
import PassmanClientService from "~/services/PassmanClientService";
import type Credential from "@binsky/passman-client-ts/lib/Model/Credential";
import { CustomCredentialFilterService } from "~/services/CustomCredentialFilterService";
import { OTPService } from "@binsky/passman-client-ts/lib/Service/OTPService";
import type { IconInterface } from "@binsky/passman-client-ts/lib/Interfaces/Credential/IconInterface";
import { onMessage } from "@/entrypoints/background/messaging";
import { CredentialFilterService, FILTERS } from "@binsky/passman-client-ts/lib/Service/CredentialFilterService";
import { SharingACL } from "@binsky/passman-client-ts/lib/Model/SharingACL";
import { i18n } from "~/lib/i18n";
import { logger } from "~/services/ConsoleLoggingService";
import EncryptionErrorSkippedCredentialStore, {
    type SkippedEncryptionErrorCredential
} from "~/services/EncryptionErrorSkippedCredentialStore";

export enum GetCredentialsListMessagingFilterType {
    DEFAULT_SEARCH_FULL_TEXT_LABEL,
    SEARCH_BY_URL
}

export type GetCredentialsListMessagingConfiguration = {
    filterText: string,
    filterType: GetCredentialsListMessagingFilterType,
    getCachedIfPossible: boolean,
    /** Vaults to list the credentials of. Defaults to the vault scope of the extension settings. */
    vaults?: VaultSelection
}

/** Vault an item of the response belongs to. */
export type NamedVaultRef = VaultRef & { vaultName: string };

export type DecryptedPartialCredentialData = CredentialRef & NamedVaultRef & {
    /** Unique across all vaults (see {@link buildCredentialKey}), unlike the guid. */
    key: string,
    label: string | null,
    username: string | null,
    email: string | null,
    password: string | null,
    otp: string | null | void,   // current OTP, not the secret
    icon: IconInterface | null,
    is_shared_with_me: boolean | null,
    is_shared_with_others: boolean | null,
    can_write: boolean | null,
}

/** Non-secret identity of a credential with malformed (non-string) decrypted field values. */
export type MalformedFieldDataCredential = NamedVaultRef & {
    guid: string,
    label: string,
    malformedFields: string[]
}

/** A vault whose credentials are missing in the response. */
export type FailedVault = NamedVaultRef & { reason: LoadVaultFailure['status'] };

export type GetCredentialsListMessagingResponse = {
    /** True if at least one of the requested vaults could be read, see {@link failedVaults} for the others. */
    status: boolean,
    errorMessage: string | null,
    decryptedPartialCredentialData: DecryptedPartialCredentialData[],
    invalidUrlProvided: boolean | null,
    /** Credentials remembered because a filter skipped them after an encryption error. Empty when this request did not read the store. */
    failedVaults: FailedVault[],
    encryptionErrorSkippedCredentials: (SkippedEncryptionErrorCredential & NamedVaultRef)[],
    /**
     * Not deleted, visible credentials of the vaults, where malformed field data has been detected so far.
     * Only covers fields that have been decrypted (read), like the listed fields of this response.
     */
    malformedFieldDataCredentials: MalformedFieldDataCredential[]
}

const toNamedVaultRef = (vaultInfo: SyncedVaultInfo): NamedVaultRef => ({
    connectionId: vaultInfo.connectionId,
    vaultGuid: vaultInfo.guid,
    vaultName: vaultInfo.name
});

const toMalformedFieldDataCredential = (credential: Credential, vaultInfo: SyncedVaultInfo): MalformedFieldDataCredential => ({
    ...toNamedVaultRef(vaultInfo),
    guid: credential.guid,
    label: typeof credential.label === 'string' ? credential.label : '',
    malformedFields: [...credential.getMalformedFields()]
});

/**
 * Collects credentials with detected malformed field data, that vault recovery would scan (not hidden, not deleted).
 */
export function collectMalformedFieldDataCredentials(credentials: Credential[], vaultInfo: SyncedVaultInfo): MalformedFieldDataCredential[] {
    return credentials
        .filter((credential) => !credential.hidden && !CredentialFilterService.isDeleted(credential) && credential.hasMalformedFieldData())
        .map((credential) => toMalformedFieldDataCredential(credential, vaultInfo));
}

export function toDecryptedPartialCredentialData(
    credential: Credential,
    vaultInfo: SyncedVaultInfo,
    forPicker: boolean = false
): DecryptedPartialCredentialData {
    const vaultRef = toNamedVaultRef(vaultInfo);
    const key = buildCredentialKey({ ...vaultRef, guid: credential.guid });
    if (forPicker) {
        return {
            ...vaultRef,
            key,
            guid: credential.guid,
            label: credential.label,
            username: credential.username,
            email: credential.email,
            password: credential.password,
            otp: null,
            icon: credential.icon,
            is_shared_with_me: null,
            is_shared_with_others: null,
            can_write: null,
        };
    }
    return {
        ...vaultRef,
        key,
        guid: credential.guid,
        label: credential.label,
        username: credential.username,
        email: credential.email,
        password: credential.password,
        otp: OTPService.updateOTP(credential.otp),
        icon: credential.icon,
        is_shared_with_me: credential.hasValidSharedKey() ? true : null,
        is_shared_with_others: credential.acl ? true : null,
        can_write: credential.acl === undefined
            ? true
            : credential.acl.permissions.hasPermission(SharingACL.permissions.WRITE),
    };
}

onMessage('getPartiallyDecryptedFilteredCredentialsList', async (message) => {
    let errorMessage: string | null = null;
    let invalidUrlProvided: boolean | null = null;
    const decryptedPartialCredentialData: DecryptedPartialCredentialData[] = [];
    const failedVaults: FailedVault[] = [];
    const encryptionErrorSkippedCredentials: (SkippedEncryptionErrorCredential & NamedVaultRef)[] = [];
    const malformedFieldDataCredentials: MalformedFieldDataCredential[] = [];

    const createResponse = (status: boolean): GetCredentialsListMessagingResponse => ({
        status,
        errorMessage,
        decryptedPartialCredentialData,
        invalidUrlProvided,
        failedVaults,
        encryptionErrorSkippedCredentials,
        malformedFieldDataCredentials
    });

    const body = message.data;
    const filterTextIsString = typeof body?.filterText === 'string';
    const invalidBody = body === undefined
        || !filterTextIsString
        || body.filterType === undefined
        || body.getCachedIfPossible === undefined;

    if (invalidBody) {
        errorMessage = i18n.getMessage('invalid_request_check_body');
        return createResponse(false);
    }

    const backendPassmanClient = await PassmanClientService.getBackendPassmanClient();
    if (!backendPassmanClient) {
        return createResponse(false);
    }

    const vaultInfos = await SyncedVaultService.resolveVaultInfos(body.vaults);
    if (vaultInfos.length === 0) {
        errorMessage = typeof body.vaults === 'object'
            ? i18n.getMessage('could_not_get_selected_vault_by_guid')
            : i18n.getMessage('could_not_get_default_vault_info');
        return createResponse(false);
    }

    // The skipped credentials store reads and rewrites the entries of all vaults at once, so never access it in parallel
    if (body.getCachedIfPossible === false) {
        for (const vaultInfo of vaultInfos) {
            try {
                // clear all stored encryption errors since we'll do a full refresh now
                await EncryptionErrorSkippedCredentialStore.clear(vaultInfo.guid);
            } catch (exception) {
                logger.error('[getPartiallyDecryptedFilteredCredentialsList] failed to clear skipped encryption errors', exception);
            }
        }
    }

    const loadResults = await SyncedVaultService.loadVaults(backendPassmanClient, vaultInfos, {
        cached: body.getCachedIfPossible,
        // should not be needed, but having no custom credential here could lead to an caching issue
        refreshIfEmpty: 'network'
    });

    for (const loadResult of loadResults) {
        const vaultInfo = loadResult.vaultInfo;
        const namedVaultRef = toNamedVaultRef(vaultInfo);
        const skippedEncryptionErrors: Credential[] = [];

        if (loadResult.status === 'unlocked') {
            try {
                const onEncryptionErrorSkippedCredential = (credential: Credential) => {
                    skippedEncryptionErrors.push(credential);
                };
                const vaultCredentials = loadResult.vault.credentials;
                const filteredCredentials = body.filterType === GetCredentialsListMessagingFilterType.SEARCH_BY_URL
                    ? await CustomCredentialFilterService.getCredentialsByUrl(
                        body.filterText,
                        vaultCredentials,
                        onEncryptionErrorSkippedCredential
                    )
                    : CredentialFilterService.getFilteredCredentials(
                        vaultCredentials,
                        FILTERS.SHOW_ALL,
                        body.filterText,
                        undefined,
                        undefined,
                        onEncryptionErrorSkippedCredential
                    );

                if (filteredCredentials === null) {
                    // an empty result for an invalid URL is not an error, but we need to know about it, like in the IndexPage UI
                    invalidUrlProvided = true;
                }

                const vaultItems: DecryptedPartialCredentialData[] = [];
                const vaultMalformedCredentials: MalformedFieldDataCredential[] = [];
                for (const filteredCredential of filteredCredentials ?? []) {
                    vaultItems.push(toDecryptedPartialCredentialData(filteredCredential, vaultInfo));

                    // Checked after building the response item, since that decrypts (and thereby checks) the listed fields.
                    // May won't cover all credentials with malformed field data. Using collectMalformedFieldDataCredentials would be
                    // the most reliable solution, but would add up to the response time every time the extension is opened.
                    if (filteredCredential.hasMalformedFieldData()) {
                        vaultMalformedCredentials.push(toMalformedFieldDataCredential(filteredCredential, vaultInfo));
                    }
                }
                // not via push(...items), since that is limited by the maximum amount of function arguments
                vaultItems.forEach((item) => decryptedPartialCredentialData.push(item));
                vaultMalformedCredentials.forEach((item) => malformedFieldDataCredentials.push(item));
            } catch (exception) {
                logger.error('[getPartiallyDecryptedFilteredCredentialsList] failed to filter the vault credentials', exception);
                failedVaults.push({ ...namedVaultRef, reason: 'failed' });
            }
        } else {
            failedVaults.push({ ...namedVaultRef, reason: loadResult.status });
        }

        try {
            const skippedCredentials = await EncryptionErrorSkippedCredentialStore.merge(vaultInfo.guid, skippedEncryptionErrors);
            for (const skippedCredential of skippedCredentials) {
                encryptionErrorSkippedCredentials.push({ ...skippedCredential, ...namedVaultRef });
            }
        } catch (exception) {
            logger.error('[getPartiallyDecryptedFilteredCredentialsList] failed to store skipped encryption errors', exception);
        }
    }

    const status = failedVaults.length < vaultInfos.length;
    if (!status) {
        errorMessage = failedVaults[0].reason === 'wrong_password'
            ? i18n.getMessage('could_not_decrypt_vault')
            : i18n.getMessage('could_not_get_or_decrypt_vault');
    }
    return createResponse(status);
});
