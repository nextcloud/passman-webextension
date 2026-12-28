import PassmanClientService from "~/services/PassmanClientService";
import ServerConnectionDirectoryService from "~/services/ServerConnectionDirectoryService";
import { ExtensionBadgeService } from "~/services/backend/ExtensionBadgeService";
import ContentScriptService from "~/services/backend/ContentScriptService";
import { onMessage } from '../messaging';
import { i18n } from "~/lib/i18n";
import { logger } from "~/services/ConsoleLoggingService";

export interface SetDefaultVaultRequest {
    guid: string;
    password: string | null;
}

export interface SetDefaultVaultResponse {
    status: boolean;
    errorMessage: string | null;
}

onMessage('setDefaultVault', async (message) => {
    let status = false;
    let errorMessage = null;

    await PassmanClientService.getBackendPassmanClient().then(async (backendPassmanClient) => {
        if (backendPassmanClient) {
            await backendPassmanClient.preloadVaults(true, true);
            // do not request cached vault here to prevent calling vault.refresh() later on it
            return await backendPassmanClient.getFullVaultByGuid(message.data.guid).then(async (vault) => {
                if (vault) {
                    // await vault.refresh();
                    if (!!message.data.password && vault.testVaultKey(message.data.password)) {
                        status = true;
                        vault.vaultKey = message.data.password;
                        const vaultInfo = {
                            guid: message.data.guid,
                            name: vault.name,
                            password: message.data.password
                        };
                        const { additionalVaults } = await ServerConnectionDirectoryService.getActiveVaultConfiguration();
                        if (additionalVaults.some((additionalVault) => additionalVault.guid === vaultInfo.guid)) {
                            // swap them, so that the previous default vault stays synced
                            await ServerConnectionDirectoryService.upsertAdditionalVaultForActiveConnection(vaultInfo);
                            await ServerConnectionDirectoryService.promoteAdditionalVaultForActiveConnection(vaultInfo.guid);
                        } else {
                            await ServerConnectionDirectoryService.setDefaultVaultForActiveConnection(vaultInfo);
                        }
                    } else {
                        errorMessage = i18n.getMessage('vault_decrypt_failed_with_password');
                        logger.error(errorMessage);
                    }
                } else {
                    errorMessage = i18n.getMessage('could_not_get_selected_vault_by_guid');
                    logger.error(errorMessage);
                }
            });
        } else {
            errorMessage = i18n.getMessage('could_not_get_passman_client');
            logger.error(errorMessage);
        }
    });

    if (status) {
        // the badges and the credentials that are already loaded in open tabs depend on the default vault
        ExtensionBadgeService.updateAllTabsIcon();
        void ContentScriptService.reloadCredentialsInAllTabs();
    }

    return {
        status,
        errorMessage
    };
});
