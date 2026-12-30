import SyncedVaultService from "~/services/SyncedVaultService";
import PassmanClientService from "~/services/PassmanClientService";
import ExtensionUnlockService from "~/services/ExtensionUnlockService";
import { onMessage } from '../messaging';
import { logger } from "~/services/ConsoleLoggingService";

export interface UnlockExtensionRequest {
    extensionUnlockPassword: string;
    refreshAfterUnlock: boolean;
}

export interface UnlockExtensionResponse {
    status: boolean;
}

/**
 * The extension frontend can be locked from the frontend itself, but it should additionally call this messaging endpoint,
 * to ensure the decrypted cache within the background service worker will be cleared without delay.
 * @param req
 * @param res
 */
onMessage('unlockExtension', async (message) => {
    let status = false;
    try {
        status = await ExtensionUnlockService.unlock(message.data.extensionUnlockPassword);

        if (status && message.data.refreshAfterUnlock) {
            try {
                const backendPassmanClient = await PassmanClientService.getBackendPassmanClient();
                logger.debug("backendPassmanClient", backendPassmanClient);

                if (backendPassmanClient) {
                    const vaultInfos = await SyncedVaultService.getVaultInfos('all');

                    if (vaultInfos.length > 0) {
                        // refreshes all synced vaults, independent of the vault scope; failures are logged per vault
                        await SyncedVaultService.loadVaults(backendPassmanClient, vaultInfos, { cached: false });
                        await backendPassmanClient.preloadVaults();
                    } else {
                        logger.error('No configured vault found');
                    }
                }
            } catch (exception) {
                logger.error('Could not get or decrypt vault:', exception);
                // Don't fail the entire unlock process if vault refresh fails
            }
        }
    } catch (error) {
        logger.error('Error in unlockExtension handler:', error);
    }

    return {
        status
    };
});
