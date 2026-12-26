import ExtensionUnlockService from "@/services/ExtensionUnlockService";
import { CustomCredentialFilterService } from "@/services/CustomCredentialFilterService";
import type { UnlockedVault } from "@/services/SyncedVaultService";
import ContextMenuService, { type ContextMenuCredential } from "@/services/backend/ContextMenuService";
import { i18n } from "@/lib/i18n";
import browser from "webextension-polyfill";
import type Credential from "@binsky/passman-client-ts/lib/Model/Credential";
import EncryptionErrorSkippedCredentialStore from "@/services/EncryptionErrorSkippedCredentialStore";
import { logger } from "~/services/ConsoleLoggingService";

/**
 * Required manifest-specific browser action assignment, since webextension-polyfill does not yet have a solution for it.
 * https://github.com/mozilla/webextension-polyfill/issues/329
 */
const browserAction = import.meta.env.MANIFEST_VERSION === 2 ? browser.browserAction : browser.action;

export class ExtensionBadgeService {
    public static readonly DEFAULT_BADGE_BG_COLOR = '#0082c9';

    public static readonly updateAllTabsIcon = (isFrontendCall = false) => {
        ExtensionUnlockService.isUnlocked().then((isUnlocked) => {
            if (isUnlocked) {
                ExtensionUnlockService.getUnlockedVaults(undefined, isFrontendCall).then(async (vaults) => {
                    if (vaults.length > 0) {
                        browser.tabs.query({}).then(async (tabs) => {
                            for (const tab of tabs) {
                                await ExtensionBadgeService.createIconForTab(tab, true, vaults, isFrontendCall);
                            }
                        });
                    }
                });
            } else {
                ExtensionBadgeService.displayLockIcons();
            }
        });
    }

    /**
     * Creates / updates the tab icon with the credential count. Updates the tab specific context menu as well (if it is active).
     * @param tab
     * @param ignoreUnlockedCheck could cause errors if this is true, but the extension is not unlocked! use carefully!
     * @param vaults Unlocked vaults to count the credentials of. Defaults to the vaults of the vault scope from the extension settings.
     * @param isFrontendCall
     */
    public static readonly createIconForTab = async (tab: browser.Tabs.Tab, ignoreUnlockedCheck = false, vaults?: UnlockedVault[], isFrontendCall = false) => {
        vaults ??= await ExtensionUnlockService.getUnlockedVaults(undefined, isFrontendCall);
        const url = tab.url ?? tab.pendingUrl;

        if (vaults.length === 0 || !ignoreUnlockedCheck && !await ExtensionUnlockService.isUnlocked() || !url) {
            return;
        }

        const credentialsForUrl: ContextMenuCredential[] = [];
        for (const { vault, vaultInfo } of vaults) {
            const skippedEncryptionErrors: Credential[] = [];
            const vaultCredentialsForUrl = await CustomCredentialFilterService.getCredentialsByUrl(
                url,
                vault.credentials,
                (credential) => {
                    skippedEncryptionErrors.push(credential);
                }
            );
            for (const credential of vaultCredentialsForUrl ?? []) {
                credentialsForUrl.push({ credential, vaultInfo });
            }
            if (skippedEncryptionErrors.length > 0) {
                try {
                    await EncryptionErrorSkippedCredentialStore.merge(vault.guid, skippedEncryptionErrors);
                } catch (exception) {
                    logger.error('[ExtensionBadgeService] failed to store skipped encryption errors', exception);
                }
            }
        }
        const credentialAmount = credentialsForUrl.length;

        if (tab.active) {
            ContextMenuService.updateActiveTabSpecificContextMenuItems(credentialsForUrl);
        }

        await browserAction.setBadgeText({
            text: credentialAmount.toString(),
            tabId: tab.id
        });
        await browserAction.setBadgeBackgroundColor({
            color: ExtensionBadgeService.DEFAULT_BADGE_BG_COLOR,
            tabId: tab.id
        });

        const plural = (credentialAmount === 1) ? i18n.getMessage('credential') : i18n.getMessage('credentials');
        await browserAction.setTitle({
            title: i18n.getMessage('browser_action_title_login', [credentialAmount.toString(), plural.toString().toLowerCase()]),
            tabId: tab.id
        });
    }

    public static readonly displayLockIcons = () => {
        browser.tabs.query({}).then(async (tabs) => {
            for (const tab of tabs) {
                await browserAction.setBadgeText({
                    text: '🔑',
                    tabId: tab.id
                });
                await browserAction.setBadgeBackgroundColor({
                    color: '#ff0000',
                    tabId: tab.id
                });
                await browserAction.setTitle({
                    title: i18n.getMessage('browser_action_title_locked'),
                    tabId: tab.id
                });
            }
        });
    }
}
