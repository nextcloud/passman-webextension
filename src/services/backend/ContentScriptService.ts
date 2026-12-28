import browser from "webextension-polyfill";
import { sendMessage } from "@/entrypoints/background/messaging";
import { RemoteCallableFunctionNames, RemoteCallableFunctions } from "@/entrypoints/content/remoteCallableFunctions";
import { logger } from "@/services/ConsoleLoggingService";

type ReloadMethod = RemoteCallableFunctionNames.reloadCredentials | RemoteCallableFunctionNames.reloadPicker;

/** Notifies the content scripts of open tabs about state changes. The methods never reject. */
export default class ContentScriptService {
    /**
     * Makes the content scripts of all tabs drop their decrypted credentials and request them again.
     * Required whenever the vaults in scope have changed, since every content script keeps its own list.
     */
    public static reloadCredentialsInAllTabs(): Promise<void> {
        return ContentScriptService.callInTabs(RemoteCallableFunctionNames.reloadCredentials, {});
    }

    /**
     * Re-initializes the picker of all tabs. After the extension has been locked, this unloads the picker
     * and drops the decrypted credentials, so it must not be limited to the active tab.
     */
    public static reloadPickerInAllTabs(): Promise<void> {
        return ContentScriptService.callInTabs(RemoteCallableFunctionNames.reloadPicker, {});
    }

    /**
     * Re-initializes the picker of the active tab of every window. Sufficient after the extension has been unlocked,
     * since the content scripts of all other tabs do that on their own as soon as their tab becomes visible.
     */
    public static reloadPickerInActiveTabs(): Promise<void> {
        return ContentScriptService.callInTabs(RemoteCallableFunctionNames.reloadPicker, { active: true });
    }

    private static async callInTabs(method: ReloadMethod, query: browser.Tabs.QueryQueryInfoType): Promise<void> {
        try {
            const tabs = await browser.tabs.query(query);
            await Promise.all(tabs.map((tab) => ContentScriptService.callInTab(method, tab.id)));
        } catch (exception) {
            logger.error(`[ContentScriptService] ${method} failed`, exception);
        }
    }

    private static async callInTab(method: ReloadMethod, tabId?: number): Promise<void> {
        if (tabId === undefined) {
            return;
        }
        try {
            await sendMessage(RemoteCallableFunctions.remoteFunctionCallMessageName, { method }, tabId);
        } catch (exception) {
            // expected for tabs without a content script, like "chrome://extensions/"
            logger.debug(`[ContentScriptService] ${method} failed in tab ${tabId}`, exception);
        }
    }
}
