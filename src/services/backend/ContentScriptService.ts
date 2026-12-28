import browser from "webextension-polyfill";
import { sendMessage } from "@/entrypoints/background/messaging";
import { RemoteCallableFunctionNames, RemoteCallableFunctions } from "@/entrypoints/content/remoteCallableFunctions";
import { logger } from "@/services/ConsoleLoggingService";

export default class ContentScriptService {
    /**
     * Makes the content scripts of all tabs drop their decrypted credentials and request them again.
     * Required whenever the vaults in scope have changed, since every content script keeps its own list. Never rejects.
     */
    public static async reloadCredentialsInAllTabs(): Promise<void> {
        try {
            const tabs = await browser.tabs.query({});
            await Promise.all(tabs.map((tab) => ContentScriptService.reloadCredentialsInTab(tab.id)));
        } catch (exception) {
            logger.error("[ContentScriptService] failed to reload the credentials in all tabs", exception);
        }
    }

    private static async reloadCredentialsInTab(tabId?: number): Promise<void> {
        if (tabId === undefined) {
            return;
        }
        try {
            await sendMessage(
                RemoteCallableFunctions.remoteFunctionCallMessageName,
                { method: RemoteCallableFunctionNames.reloadCredentials },
                tabId,
            );
        } catch (exception) {
            // expected for tabs without a content script, like "chrome://extensions/"
            logger.debug(`[ContentScriptService] could not reload the credentials in tab ${tabId}`, exception);
        }
    }
}
