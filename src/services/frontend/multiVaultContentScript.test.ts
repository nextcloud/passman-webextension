import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { DecryptedPartialCredentialData } from "~/entrypoints/background/messages/getPartiallyDecryptedFilteredCredentialsList";
import { buildCredentialKey } from "~/lib/credentialRef";
import type { PendingDoorhangerCredential } from "~/services/backend/DoorhangerPendingCredentialService";

/** Picker, autofill and doorhanger services of the content script, with mocked background messages. */
const silentLogger = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {}, log: () => {} };
const fillFields = mock((..._args: unknown[]) => {});
const requests: { name: string; data: any }[] = [];
let responses: Record<string, (data: any) => unknown> = {};

mock.module("webextension-polyfill", () => ({ default: {} }));
mock.module("~/services/frontend/NotyService", () => ({ default: {} }));
mock.module("~/entrypoints/background/messaging", () => ({
    sendMessage: async (name: string, data: unknown) => {
        requests.push({ name, data });
        return responses[name]?.(data);
    },
    onMessage: () => {},
}));
mock.module("~/services/ConsoleLoggingService", () => ({ default: {}, logger: silentLogger }));
mock.module("~/assets/images/passwordPickerIcon.svg", () => ({ default: "" }));
mock.module("~/stores/extensionUnlockStateStore", () => ({ ExtensionUnlockState: { UNLOCKED: "unlocked" } }));
mock.module("~/services/frontend/DynamicFormDetectionService", () => ({
    DynamicFormDetectionService: new Proxy({}, { get: (_target, name) => (name === "isFormProcessed" ? () => false : () => {}) }),
}));
mock.module("~/services/frontend/LegacyFormManagerService", () => ({
    LegacyFormManagerService: { getLoginFieldsPerForm: () => [{ _form: { addEventListener: () => {} } }], fillFields },
}));
(globalThis as any).window = { location: { href: "https://x.test/login" }, setTimeout, clearTimeout };

const { PasswordPickerService } = await import("./PasswordPickerService");
const { DoorhangerService } = await import("./DoorhangerService");

const credential = (vault: string, password = "pw", guid = "same-guid"): DecryptedPartialCredentialData => {
    const ref = { connectionId: "c", vaultGuid: `vault-${vault}`, guid };
    return {
        ...ref, key: buildCredentialKey(ref), vaultName: vault, label: "x.test", username: "me", email: "", password,
        otp: null, icon: null, is_shared_with_me: null, is_shared_with_others: null, can_write: null,
    };
};
const listResponse = (items: DecryptedPartialCredentialData[], failedVaults: unknown[] = []) => ({
    status: true, decryptedPartialCredentialData: items, failedVaults,
});
const pending: PendingDoorhangerCredential = {
    username: "me", password: "new", url: "https://x.test/login", label: "x.test", capturedAt: 1, originUrl: "https://x.test/login",
};
const requestsOf = (name: string) => requests.filter((request) => request.name === name).map((request) => request.data);
const openPage = async (hidePicker = () => {}) => {
    PasswordPickerService.initPickerForPage(() => {}, hidePicker, {
        enableDoorhanger: false, enablePasswordPicker: false, mergedPageRules: { autofillEnabled: true },
    } as any);
    await Bun.sleep(5);
};

beforeEach(() => {
    PasswordPickerService.unloadPicker();
    requests.length = 0;
    fillFields.mockClear();
    responses = {
        getAutofillEnabledState: () => ({ autofillEnabled: true }),
        getPendingDoorhangerCredential: () => ({ status: true, pending: null }),
        getExtensionUnlockState: () => ({ status: "unlocked" }),
        createCredentialForPicker: () => ({ status: true, decryptedPartialCredentialData: credential("Work") }),
        updateCredentialForDoorhanger: () => ({ status: true, decryptedPartialCredentialData: credential("Work") }),
        getPartiallyDecryptedFilteredCredentialsList: () => listResponse([credential("Main")]),
    };
});

describe("autofill", () => {
    test("fills in the only match, using the vault scope setting", async () => {
        await openPage();
        expect(fillFields).toHaveBeenCalledTimes(1);
        expect(requestsOf("getPartiallyDecryptedFilteredCredentialsList")[0].vaults).toBeUndefined();
    });

    test("does not choose between matches of different vaults", async () => {
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main"), credential("Work")]);
        await openPage();
        expect(PasswordPickerService.decryptedPartialCredentialData).toHaveLength(2);
        expect(fillFields).not.toHaveBeenCalled();
    });

    test("does not fill in a match that may be ambiguous because a vault is missing, but lists it", async () => {
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main")], [{ vaultGuid: "vault-Work" }]);
        await openPage();
        expect(PasswordPickerService.decryptedPartialCredentialData).toHaveLength(1);
        expect(fillFields).not.toHaveBeenCalled();
    });
});

describe("picker list", () => {
    test("saves in the selected vault, and does not list it if its vault is not in scope", async () => {
        await openPage();
        const vaultRef = { connectionId: "c", vaultGuid: "vault-Work" };
        await PasswordPickerService.createCredentialFromPicker({ label: "x.test" }, vaultRef);
        expect(requestsOf("createCredentialForPicker")[0].vaultRef).toEqual(vaultRef);
        expect(PasswordPickerService.decryptedPartialCredentialData.map((item) => item.vaultName)).toEqual(["Main"]);
    });

    test("ignores a response that arrives after the picker has been unloaded", async () => {
        let respond = (_value: unknown) => {};
        responses.getPartiallyDecryptedFilteredCredentialsList = () => new Promise((resolve) => (respond = resolve));
        await openPage();
        PasswordPickerService.unloadPicker();
        respond(listResponse([credential("Main")]));
        await Bun.sleep(5);
        expect(PasswordPickerService.decryptedPartialCredentialData).toEqual([]);
        expect(fillFields).not.toHaveBeenCalled();
    });
});

describe("reload after a change of the synced vaults", () => {
    const vaultNames = () => PasswordPickerService.decryptedPartialCredentialData.map((item) => item.vaultName);

    test("replaces the list and closes the picker, without filling in the form again", async () => {
        const hidePicker = mock(() => {});
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main"), credential("Work")]);
        await openPage(hidePicker);
        expect(vaultNames()).toEqual(["Main", "Work"]);

        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main")]);
        await PasswordPickerService.reloadCredentials();
        expect(vaultNames()).toEqual(["Main"]);
        expect(hidePicker).toHaveBeenCalledTimes(1);
        expect(fillFields).not.toHaveBeenCalled();
    });

    test("drops the old credentials even if they cannot be requested again", async () => {
        await openPage();
        expect(vaultNames()).toEqual(["Main"]);
        responses.getPartiallyDecryptedFilteredCredentialsList = () => { throw new Error("no connection"); };
        await PasswordPickerService.reloadCredentials();
        expect(vaultNames()).toEqual([]);
    });

    test("also reloads an empty list, but requests nothing on pages that never needed it", async () => {
        await PasswordPickerService.reloadCredentials();
        expect(requestsOf("getPartiallyDecryptedFilteredCredentialsList")).toHaveLength(0);

        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([]);
        await openPage();
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Work")]);
        await PasswordPickerService.reloadCredentials();
        expect(vaultNames()).toEqual(["Work"]);
    });
});

describe("doorhanger", () => {
    test("always checks all vaults, and hides if any of them already contains the login", async () => {
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main", "old"), credential("Work", "new")]);
        expect(await DoorhangerService.resolveOffer(pending)).toEqual({ show: false, reason: "no_changes" });
        expect(requestsOf("getPartiallyDecryptedFilteredCredentialsList")[0].vaults).toBe("all");
    });

    test("keeps candidates with the same guid apart and updates the selected one in its vault", async () => {
        responses.getPartiallyDecryptedFilteredCredentialsList = () => listResponse([credential("Main", "old"), credential("Work", "older")]);
        const offer = await DoorhangerService.resolveOffer(pending);
        if (!offer.show) {
            throw new Error("offer expected");
        }
        expect(new Set(offer.updateCandidates.map((item) => item.key)).size).toBe(2);
        expect(offer.preselectedKey).toBe(credential("Main").key);

        await DoorhangerService.updateFromPending(pending, offer.updateCandidates[1]);
        expect(requestsOf("updateCredentialForDoorhanger")).toEqual([{
            guid: "same-guid", vaultRef: { connectionId: "c", vaultGuid: "vault-Work" }, username: "me", email: undefined, password: "new",
        }]);
    });

    test("names the vaults that could not be checked, since they may already contain the login", async () => {
        const failedVaults = [{ connectionId: "c", vaultGuid: "vault-Work", vaultName: "Work", reason: "wrong_password" }];
        const uncheckedVaultNames = async (response: unknown) => {
            responses.getPartiallyDecryptedFilteredCredentialsList = () => response;
            const offer = await DoorhangerService.resolveOffer(pending);
            return offer.show ? offer.uncheckedVaultNames : offer.reason;
        };
        expect(await uncheckedVaultNames(listResponse([], failedVaults))).toEqual(["Work"]);
        expect(await uncheckedVaultNames({ ...listResponse([], failedVaults), status: false })).toEqual(["Work"]);
        expect(await uncheckedVaultNames(listResponse([]))).toEqual([]);
        // already stored in a vault that could be checked
        expect(await uncheckedVaultNames(listResponse([credential("Main", "new")], failedVaults))).toBe("no_changes");
    });

    test("adds to the selected vault, or to the default vault without a selection", async () => {
        const vaultRef = { connectionId: "c", vaultGuid: "vault-Work" };
        await DoorhangerService.addFromPending(pending, vaultRef);
        await DoorhangerService.addFromPending(pending);
        expect(requestsOf("createCredentialForPicker").map((data) => data.vaultRef)).toEqual([vaultRef, undefined]);
    });
});
