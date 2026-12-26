import SyncedVaultService from "~/services/SyncedVaultService";
import PassmanClientService from "~/services/PassmanClientService";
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

export interface UpdateCredentialForDoorhangerMessagingRequest {
    guid: string;
    /** Vault that contains the credential. Defaults to the default vault. */
    vaultRef?: VaultRef;
    username?: string;
    email?: string;
    password: string;
}

export interface UpdateCredentialForDoorhangerMessagingResponse {
    status: boolean;
    errorMessage?: string;
    decryptedPartialCredentialData?: DecryptedPartialCredentialData;
}

onMessage('updateCredentialForDoorhanger', async (message) => {
    let status = false;
    let errorMessage: string | undefined = undefined;
    let decryptedPartialCredentialData: DecryptedPartialCredentialData | undefined = undefined;
    const data = message.data;

    let senderTab: browser.Tabs.Tab | undefined = undefined;
    try {
        if (message.sender?.tab?.id) {
            senderTab = await browser.tabs.get(message.sender.tab.id);
        }
    } catch (error) {
        logger.warn('Could not get sender tab:', error);
    }

    if (!data?.guid || !data.password) {
        errorMessage = i18n.getMessage('no_credential_data_provided');
        return { status, errorMessage };
    }
    if (!senderTab) {
        errorMessage = i18n.getMessage('no_source_tab_found');
        return { status, errorMessage };
    }

    await PassmanClientService.getBackendPassmanClient().then(async (backendPassmanClient) => {
        if (backendPassmanClient) {
            return await SyncedVaultService.getVaultInfoByRefOrDefault(data.vaultRef).then(async (vaultInfo) => {
                try {
                    if (vaultInfo) {
                        const loadResult = await SyncedVaultService.loadVault(backendPassmanClient, vaultInfo, { cached: true });
                        if (loadResult.status === 'unlocked') {
                            const myVault = loadResult.vault;

                            const credential = myVault.getCredentialByGuid(data.guid);
                            if (!credential) {
                                errorMessage = i18n.getMessage('credential_update_error');
                                return;
                            }

                            const currentData = credential.exportData();
                            credential.updateData({
                                ...currentData,
                                ...(data.username !== undefined ? { username: data.username } : {}),
                                ...(data.email !== undefined ? { email: data.email } : {}),
                                password: data.password
                            });

                            if (await credential.update()) {
                                status = true;
                                decryptedPartialCredentialData = toDecryptedPartialCredentialData(credential, vaultInfo, true);

                                ExtensionBadgeService.createIconForTab(senderTab);
                            } else {
                                errorMessage = i18n.getMessage('credential_update_error');
                            }
                        } else if (loadResult.status === 'failed') {
                            errorMessage = i18n.getMessage('could_not_get_or_decrypt_vault');
                        } else {
                            errorMessage = i18n.getMessage('could_not_decrypt_vault');
                        }
                    } else {
                        errorMessage = data.vaultRef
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
