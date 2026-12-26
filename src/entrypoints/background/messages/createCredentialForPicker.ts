import SyncedVaultService from "~/services/SyncedVaultService";
import PassmanClientService from "~/services/PassmanClientService";
import Credential from "@binsky/passman-client-ts/lib/Model/Credential";
import type {
    DecryptedCredentialInterface
} from "@binsky/passman-client-ts/lib/Interfaces/Credential/DecryptedCredentialInterface";
import {
    type DecryptedPartialCredentialData,
    toDecryptedPartialCredentialData
} from "./getPartiallyDecryptedFilteredCredentialsList";
import { ExtensionBadgeService } from "~/services/backend/ExtensionBadgeService";
import browser from "webextension-polyfill";
import type { VaultRef } from "~/lib/credentialRef";
import { onMessage } from "@/entrypoints/background/messaging";
import { i18n } from "~/lib/i18n";
import { logger } from "~/services/ConsoleLoggingService";

export interface CreateCredentialForPickerMessagingRequest {
    credentialData: Partial<DecryptedCredentialInterface>;
    /** Vault to save the credential in. Defaults to the default vault. */
    vaultRef?: VaultRef;
}

export interface CreateCredentialForPickerMessagingResponse {
    status: boolean;
    errorMessage?: string;
    decryptedPartialCredentialData?: DecryptedPartialCredentialData;
}

onMessage('createCredentialForPicker', async (message) => {
    let status = false;
    let errorMessage = undefined;
    let decryptedPartialCredentialData = undefined;
    const credentialData = message.data?.credentialData;

    // Get the tab from sender information
    let senderTab: browser.Tabs.Tab | undefined = undefined;
    try {
        if (message.sender?.tab?.id) {
            senderTab = await browser.tabs.get(message.sender.tab.id);
        }
    } catch (error) {
        logger.warn('Could not get sender tab:', error);
    }

    if (!credentialData) {
        errorMessage = i18n.getMessage('no_credential_data_provided');
        return {
            status,
            errorMessage
        };
    }
    if (!senderTab) {
        errorMessage = i18n.getMessage('no_source_tab_found');
        return {
            status,
            errorMessage
        };
    }

    await PassmanClientService.getBackendPassmanClient().then(async (backendPassmanClient) => {
        if (backendPassmanClient) {
            return await SyncedVaultService.getVaultInfoByRefOrDefault(message.data?.vaultRef).then(async (vaultInfo) => {
                try {
                    if (vaultInfo) {
                        const loadResult = await SyncedVaultService.loadVault(backendPassmanClient, vaultInfo, { cached: true });
                        if (loadResult.status === 'unlocked') {
                            const myVault = loadResult.vault;

                            // Create new credential
                            const credential = new Credential(myVault, backendPassmanClient.server);
                            const initialCredentialData = credential.exportData();

                            // Validate required fields
                            if (!credentialData.label || credentialData.label.length === 0) {
                                errorMessage = i18n.getMessage('label_required');
                                return;
                            }

                            // Update credential with provided data
                            credential.updateData({
                                ...initialCredentialData,
                                ...credentialData
                            });

                            // Save credential
                            if (await credential.save()) {
                                myVault.credentials.push(credential);
                                status = true;
                                decryptedPartialCredentialData = toDecryptedPartialCredentialData(credential, vaultInfo, true);

                                // Refresh all tab badges to show updated credential counts
                                ExtensionBadgeService.createIconForTab(senderTab);
                                // credential.save() already upserted into the shared IndexedDB model store;
                                // popup opens via getFullVaultByGuid(..., true) / restore — no forced network refresh.
                                // keep it here as a reference for the future if required. maybe use it for a new feature.
                                // CustomStorageService.getUnsafeLocalStorage().set(CONTENT_SCRIPT_MODIFIED_CREDENTIALS_KEY, "true");
                            } else {
                                errorMessage = i18n.getMessage('failed_to_save_credential');
                            }
                        } else if (loadResult.status === 'failed') {
                            errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                        } else {
                            errorMessage = i18n.getMessage('could_not_decrypt_vault');
                        }
                    } else {
                        errorMessage = message.data?.vaultRef
                            ? i18n.getMessage('could_not_get_selected_vault_by_guid')
                            : i18n.getMessage('no_default_vault_info_found');
                    }
                } catch (exception) {
                    logger.error(exception);
                    errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                }
            });
        } else {
            errorMessage = i18n.getMessage('could_not_get_backend_passman_client');
        }
    });

    return {
        status,
        errorMessage,
        decryptedPartialCredentialData
    };
});
