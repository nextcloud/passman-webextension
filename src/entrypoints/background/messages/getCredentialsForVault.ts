import SyncedVaultService from "~/services/SyncedVaultService";
import PassmanClientService from "~/services/PassmanClientService";
import type {
    SerializableTransferCredentialInterface
} from "@binsky/passman-client-ts/lib/Interfaces/Credential/SerializableTransferCredentialInterface";
import type { VaultRef } from "~/lib/credentialRef";
import { onMessage } from '../messaging';
import { i18n } from "~/lib/i18n";
import { logger } from "~/services/ConsoleLoggingService";

export type GetCredentialsForVaultMessagingRequest = {
    getCachedIfPossible?: boolean
    /** Returns a single credential by guid in the serializedCredentials array, if provided. */
    guid?: string
    /** Vault to read from. Defaults to the default vault. */
    vaultRef?: VaultRef
}

export type GetCredentialsForVaultMessagingResponse = {
    status: boolean,
    errorMessage: string | null,
    serializedCredentials: SerializableTransferCredentialInterface[]
}

onMessage('getCredentialsForVault', async (message) => {
    let status = false;
    let errorMessage = null;
    let serializedCredentials: SerializableTransferCredentialInterface[] = [];
    logger.log("handler", message);

    await PassmanClientService.getBackendPassmanClient().then(async (backendPassmanClient) => {
        logger.log("backendPassmanClient", backendPassmanClient);
        if (backendPassmanClient) {
            return await SyncedVaultService.getVaultInfoByRefOrDefault(message.data?.vaultRef).then(async (vaultInfo) => {
                try {
                    if (vaultInfo) {
                        // get from cache by default except no-cache is explicitly requested
                        logger.log("getCachedIfPossible", message.data?.getCachedIfPossible);
                        const loadResult = await SyncedVaultService.loadVault(backendPassmanClient, vaultInfo, {
                            cached: message.data?.getCachedIfPossible === true,
                            refreshIfEmpty: 'network'
                        });
                        if (loadResult.status === 'unlocked') {
                            const myVault = loadResult.vault;

                            const guid = message.data?.guid;
                            if (guid) {
                                const credential = myVault.getCredentialByGuid(guid);
                                if (credential) {
                                    serializedCredentials = [credential.getAsSerializable()];
                                    status = true;
                                } else {
                                    errorMessage = i18n.getMessage('could_not_find_selected_credential');
                                }
                            } else {
                                for (const credential of myVault.credentials) {
                                    serializedCredentials.push(credential.getAsSerializable());
                                }
                                status = true;
                            }
                        } else if (loadResult.status === 'wrong_password') {
                            errorMessage = i18n.getMessage('could_not_decrypt_vault');
                        } else {
                            errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                        }
                    } else {
                        errorMessage = i18n.getMessage('no_vault_info_in_extension_settings');
                    }
                } catch (exception) {
                    logger.error('[getCredentialsForVault] background message handler failed to serialize the vault credentials', exception);
                    errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                }
            });
        }
    });

    return {
        status,
        errorMessage,
        serializedCredentials
    };
});
