import SyncedVaultService, { type SyncedVaultInfo } from "~/services/SyncedVaultService";
import { onMessage } from '../messaging';
import { logger } from "~/services/ConsoleLoggingService";

/** Info to offer a vault for selection. Never contains the vault password, since it is sent to content scripts. */
export type SelectableVault = Pick<SyncedVaultInfo, 'connectionId' | 'guid' | 'name'>;

export interface GetSyncedVaultsResponse {
    /** All synced vaults of the active connection, default vault first. Independent of the vault scope setting. */
    vaults: SelectableVault[];
}

onMessage('getSyncedVaults', async () => {
    try {
        const vaultInfos = await SyncedVaultService.getVaultInfos('all');
        return { vaults: vaultInfos.map(({ connectionId, guid, name }) => ({ connectionId, guid, name })) };
    } catch (exception) {
        logger.error('[getSyncedVaults]', exception);
        return { vaults: [] };
    }
});
