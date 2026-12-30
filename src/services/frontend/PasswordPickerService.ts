import { LegacyFormManagerService, type FillableLoginFormFields } from "~/services/frontend/LegacyFormManagerService";
import {
    type DecryptedPartialCredentialData,
    GetCredentialsListMessagingFilterType,
    type GetCredentialsListMessagingResponse
} from "~/entrypoints/background/messages/getPartiallyDecryptedFilteredCredentialsList";
import type {
    CreateCredentialForPickerMessagingResponse
} from "~/entrypoints/background/messages/createCredentialForPicker";
import type { DecryptedCredentialInterface } from "@binsky/passman-client-ts/lib/Interfaces/Credential/DecryptedCredentialInterface";
import type { PasswordGeneratorConfigurationInterface } from "@binsky/passman-client-ts/lib/Interfaces/PasswordGeneratorService/PasswordGeneratorConfigurationInterface";
import { PasswordGeneratorService } from "@binsky/passman-client-ts/lib/Service/PasswordGeneratorService";
import passwordPickerIcon from "~/assets/images/passwordPickerIcon.svg";
import { sendMessage } from "@/entrypoints/background/messaging";
import { DynamicFormDetectionService } from "~/services/frontend/DynamicFormDetectionService";
import { DoorhangerService } from "~/services/frontend/DoorhangerService";
import { GetPickerPageSettingsResponse } from "@/entrypoints/background/messages/getPickerPageSettings";
import type { PageRulesInterface } from "@/services/PageRulesService";
import type { SelectableVault } from "@/entrypoints/background/messages/getSyncedVaults";
import type { VaultRef } from "~/lib/credentialRef";
import { logger } from "~/services/ConsoleLoggingService";

export enum PASSWORD_PICKER_SECTIONS {
    ADD,
    LIST,
    SEARCH,
    GENERATE,
    PAGE_RULES
}

export class PasswordPickerService {
    private static showPickerCallback: (left: number, top: number, maxZ: any) => void;
    private static hidePickerCallback: () => void;
    public static decryptedPartialCredentialData: DecryptedPartialCredentialData[] = [];
    /** True if the credentials of at least one vault are missing in decryptedPartialCredentialData. */
    private static credentialListIsIncomplete = false;
    /** Increased by every (re)load and reset of the credential list, to ignore outdated responses. */
    private static credentialListGeneration = 0;
    /** True if the credential list has been requested for the current page, so not for pages without a login form. */
    private static credentialListIsRequested = false;
    protected static modifiedInputElementsIconRemovalCallbacks: (() => void)[] = [];

    /**
     * Initializes the password picker for the current page
     */
    public static initPickerForPage = (
        showPickerCallback: (left: number, top: number, maxZ: any) => void,
        hidePickerCallback: () => void,
        pickerPageSettings: GetPickerPageSettingsResponse
    ) => {
        PasswordPickerService.showPickerCallback = showPickerCallback;
        PasswordPickerService.hidePickerCallback = hidePickerCallback;

        // We're using the doorhanger response here to update the decryptedPartialCredentialData list in the same run; efficiency baby
        DoorhangerService.setCredentialListCallbacks({
            onUrlMatchedCredentials: (credentials) => {
                // Keep it disabled as long as the doorhanger logic is in experimental state nt prevent unexpected password picker behavior
                // Main reason to keep it disabled is to be sure not to work-around picker expected credential filters
                // The doorhanger list also contains credentials of vaults that are excluded by the vault scope setting
                // PasswordPickerService.decryptedPartialCredentialData = credentials;
            },
            onCredentialsChanged: () => {
                // reload instead of adding it directly, since its vault may be excluded by the vault scope setting
                void PasswordPickerService.loadCredentialsForPage();
            }
        });

        logger.debug("initPickerForPage");

        // Initialize current URL in detection service
        DynamicFormDetectionService.setCurrentUrl(window.location.href);

        // Process existing forms immediately
        PasswordPickerService.processLoginForms(pickerPageSettings);

        // Set up observer for dynamically added forms (SPA support)
        PasswordPickerService.setupFormObserver(pickerPageSettings);

        // Evaluate pending doorhanger after reload / content-script reinjection
        DoorhangerService.setEnabled(pickerPageSettings.enableDoorhanger);
        DoorhangerService.init();
    }

    /**
     * Processes login forms and sets up password pickers for them
     */
    private static processLoginForms = (pickerPageSettings: GetPickerPageSettingsResponse) => {
        const pageUrl = window.location.href;
        const loginFieldsPerForm = LegacyFormManagerService.getLoginFieldsPerForm();
        logger.debug("Processing login forms", pageUrl, loginFieldsPerForm);

        // If the page is ignored, we don't need to process any forms
        if (pickerPageSettings.mergedPageRules.ignorePage) {
            return;
        }

        LegacyFormManagerService.enableAutosubmitAfterFilling = pickerPageSettings.mergedPageRules.enableAutosubmit ?? false;

        if (loginFieldsPerForm.length > 0) {
            for (const loginFields of loginFieldsPerForm) {
                const form = loginFields._form;
                
                // Skip if we've already processed this form
                if (DynamicFormDetectionService.isFormProcessed(form)) {
                    logger.debug("skipping form", form, "because it has already been processed");
                    continue;
                }
                logger.debug("processing form", form);

                // Mark form as processed
                DynamicFormDetectionService.markFormAsProcessed(form);

                if (pickerPageSettings.enablePasswordPicker && form) {
                    PasswordPickerService.createPasswordPicker(form, loginFields);
                }

                if (pickerPageSettings.enableDoorhanger) {
                    // Password miner / doorhanger capture
                    loginFields._form.addEventListener("submit", () => {
                        PasswordPickerService.onFormSubmittedCallback(loginFields)
                    }, {
                        capture: true
                    });
                }
            }

            // Only fetch credentials if we haven't already (to avoid duplicate requests)
            if (PasswordPickerService.decryptedPartialCredentialData.length === 0) {
                PasswordPickerService.loadCredentialsForPage().then((isLoaded) => {
                    if (isLoaded) {
                        PasswordPickerService.performAutofillIfEnabled(pickerPageSettings.mergedPageRules);
                    }
                });
            } else {
                // no need to refetch decrypted credential data, if we already have it
                PasswordPickerService.performAutofillIfEnabled(pickerPageSettings.mergedPageRules);
            }
        }
    }

    /**
     * Load the credentials matching the current page, from the vaults selected by the vault scope setting.
     * @returns false if the list has not been updated
     */
    private static loadCredentialsForPage = async (): Promise<boolean> => {
        const generation = ++PasswordPickerService.credentialListGeneration;
        PasswordPickerService.credentialListIsRequested = true;
        try {
            const response = await sendMessage('getPartiallyDecryptedFilteredCredentialsList', {
                filterText: window.location.href,
                filterType: GetCredentialsListMessagingFilterType.SEARCH_BY_URL,
                getCachedIfPossible: true
            });
            if (generation !== PasswordPickerService.credentialListGeneration || !response.status) {
                return false;
            }
            logger.debug('Found ' + response.decryptedPartialCredentialData.length + ' logins for this site');
            PasswordPickerService.decryptedPartialCredentialData = response.decryptedPartialCredentialData;
            PasswordPickerService.credentialListIsIncomplete = response.failedVaults.length > 0;
            return true;
        } catch (error) {
            logger.error('Error loading credentials for this site:', error);
            return false;
        }
    }

    private static resetCredentials = () => {
        PasswordPickerService.credentialListGeneration++;
        PasswordPickerService.decryptedPartialCredentialData = [];
        PasswordPickerService.credentialListIsIncomplete = false;
        PasswordPickerService.credentialListIsRequested = false;
    }

    /**
     * Drop the credentials of the current page and request them again (if they have been requested before),
     * after the synced vaults or the vault scope have been changed.
     * The old list is dropped first, so that removed credentials are gone even if the request fails.
     * Does not autofill, since this also runs in tabs where the user may already have typed something into the form.
     */
    public static readonly reloadCredentials = async (): Promise<void> => {
        const wasRequested = PasswordPickerService.credentialListIsRequested;
        PasswordPickerService.resetCredentials();
        // an open picker keeps its own copy of the credentials until it is opened again
        PasswordPickerService.hidePicker();
        if (wasRequested) {
            await PasswordPickerService.loadCredentialsForPage();
        }
    }

    /**
     * Only fills in an unambiguous match, so not if there are multiple credentials (of any vault),
     * or if a vault that may contain another match could not be loaded.
     */
    private static performAutofillIfEnabled = (pageRules: PageRulesInterface) => {
        if (pageRules.autofillEnabled === false) {
            return;
        }
        sendMessage('getAutofillEnabledState').then(async (value) => {
            if (
                value.autofillEnabled === true
                && !PasswordPickerService.credentialListIsIncomplete
                && PasswordPickerService.decryptedPartialCredentialData.length === 1
            ) {
                const credentialToAutofill = PasswordPickerService.decryptedPartialCredentialData[0];
                LegacyFormManagerService.fillFields(
                    credentialToAutofill.username ?? undefined,
                    credentialToAutofill.email ?? undefined,
                    credentialToAutofill.password ?? undefined,
                    credentialToAutofill.otp ?? undefined,
                    pageRules.enableEmailAsUsernameFallbackFilling ?? true
                );
            }
        });
    }

    /**
     * Sets up dynamic form detection using DynamicFormDetectionService
     */
    private static setupFormObserver = (pickerPageSettings: GetPickerPageSettingsResponse) => {
        // Set up callback for when new forms are detected
        DynamicFormDetectionService.setFormDetectedCallback(() => {
            PasswordPickerService.processLoginForms(pickerPageSettings);
        });

        // Set up callback for when URL changes (SPA navigation)
        DynamicFormDetectionService.setUrlChangedCallback((newUrl, oldUrl) => {
            logger.debug("URL changed from", oldUrl, "to", newUrl);
            DynamicFormDetectionService.resetProcessedForms();

            // Resetting decryptedPartialCredentialData is usually only needed if ignorePath is false, because we then need to refetch the credentials
            if (!pickerPageSettings.mergedPageRules.ignorePath) {
                PasswordPickerService.resetCredentials();
            }
            PasswordPickerService.processLoginForms(pickerPageSettings);

            DoorhangerService.onUrlChanged(newUrl, oldUrl);
        });

        // Enable all detection features individually, based on the extension settings, merged with the page rules
        // todo: can we somehow measure the performance impact of the mutation observer?

        if (pickerPageSettings.mergedPageRules.enableUserEventBasedFormDetection) {
            // Only trigger manual detection when the mutation observer is currently disabled
            // todo: check if this "nor state check" is actually still needed (because we now have the page rules feature)
            DynamicFormDetectionService.enableUserEventDetection();
        }

        if (pickerPageSettings.mergedPageRules.enableFormDetectionOnUrlPopstateEvents) {
            DynamicFormDetectionService.enableUrlPopstateCheck();
        }

        if (pickerPageSettings.mergedPageRules.enableFormDetectionOnUrlChangesByInterval) {
            DynamicFormDetectionService.enableUrlIntervalCheck(1000);
        }

        if (pickerPageSettings.mergedPageRules.enableFormDetectionByMutationObserver) {
            DynamicFormDetectionService.enableMutationObserver();
        }
    }

    public static readonly unloadPicker = () => {
        PasswordPickerService.modifiedInputElementsIconRemovalCallbacks.forEach(cb => cb());
        PasswordPickerService.modifiedInputElementsIconRemovalCallbacks = [];
        
        // Clean up dynamic form detection service
        DynamicFormDetectionService.cleanup();

        DoorhangerService.unload();
        
        // Clear credentials data
        PasswordPickerService.resetCredentials();
    }

    public static readonly hidePicker = () => {
        if (PasswordPickerService.hidePickerCallback) {
            PasswordPickerService.hidePickerCallback();
        }
    }

    private static onFormIconClick = (event?: MouseEvent, data?: {
        width: number,
        height: number,
        el: HTMLInputElement,
        form: HTMLFormElement
    }) => {
        if (!event || !data) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const offsetX = event.offsetX;
        const offsetRight = (data.width - offsetX);

        // only open iframe, if the mouse clicked at the passman icon in the input element
        // using data.height as replacement for the icon width, since it is automatically resized to fill the element height
        if (offsetRight < data.height) {
            PasswordPickerService.showPasswordPicker(data.el, data.form);
        }
    }

    private static getMaxZ = () => {
        return Math.max.apply(null,
            Array.from(document.querySelectorAll('body *')).map(function (e) {
                if (window.getComputedStyle(e).position !== 'static') {
                    return parseInt(window.getComputedStyle(e).zIndex) || 1;
                }
            }).filter(function (value) {
                return typeof value === 'number';
            })
        );
    }

    private static showPasswordPicker = (el: HTMLInputElement, form: HTMLFormElement) => {
        var passwordPickerFrames = document.querySelectorAll('#password_picker');
        if (passwordPickerFrames.length > 1) {
            return;
        }

        let clickField = null;
        let clickFieldPos = null;
        let clickFieldVisible = null;

        for (const element of form.getElementsByTagName('input')) {
            if (element == el) {
                // we found the element, the user has initially clicked on
                logger.debug("we found the element, the user has initially clicked on", element);
                clickField = element;
            }
            /*if (element.type == 'password') {
                passwordField = element;
            }*/
        }

        // var loginField = form[0] as HTMLElement;
        if (clickField != null) {
            clickFieldPos = clickField.getBoundingClientRect();
            clickFieldVisible = window.getComputedStyle(clickField).display !== 'none';
        }

        let left = clickFieldPos?.left ?? 0;    // todo: is 0 a good fallback? how could we guess the position?
        let top = clickFieldPos?.bottom ?? 0;   // attach picker to the bottom of the clicked element; todo: ^
        let maxZ = PasswordPickerService.getMaxZ();

        PasswordPickerService.showPickerCallback(left, top, maxZ);

        //var pickerUrl = chrome.extension.getURL('/html/inject/password_picker.html');
        //var picker = document.getElementById('password_picker');
        //logger.log(picker);
        //picker.classList.add('passwordPickerIframe');
        //picker.setAttribute('scrolling', 'no');
        //picker.setAttribute('height', '385');
        //picker.setAttribute('width', '350');
        //picker.setAttribute('frameborder', '0');
        //picker.setAttribute('src', pickerUrl);
        /*picker.style.position = 'absolute';
        picker.style.left = left + 'px';
        picker.style.zIndex = maxZ + 10;
        picker.style.top = top + 'px';*/
        //document.body.insertBefore(picker, document.body.firstChild);

        // todo: what is this line? :
        //activeForm = form;

        /*var existingPickers = document.querySelectorAll('.passwordPickerIframe:not(:last-child)');
        existingPickers.forEach(function(picker) {
            picker.remove();
        });*/
    }


    private static createFormIcon = (el: HTMLInputElement, form: HTMLFormElement) => {
        if (el.type == 'email' || el.type == 'password' || el.type == 'text') {
            const width = el.offsetWidth;
            const height = el.offsetHeight;

            // Store original styles to restore later
            const originalBackgroundImage = el.style.backgroundImage;
            const originalBackgroundRepeat = el.style.backgroundRepeat;
            const originalStyle = el.getAttribute('style') || '';

            el.style.backgroundImage = 'url("' + passwordPickerIcon + '")';
            el.style.backgroundRepeat = 'no-repeat';
            el.style.cssText = el.getAttribute('style') + ' background-position: right 3px center !important;';

            const clickHandler = function (event: MouseEvent) {
                PasswordPickerService.onFormIconClick(event, { width: width, height: height, el: el, form: form });
            };

            el.removeEventListener('click', PasswordPickerService.onFormIconClick);
            el.addEventListener('click', clickHandler);

            PasswordPickerService.modifiedInputElementsIconRemovalCallbacks.push(() => {
                // Remove the click event listener
                el.removeEventListener('click', clickHandler);

                // Restore original styles
                el.style.backgroundImage = originalBackgroundImage;
                el.style.backgroundRepeat = originalBackgroundRepeat;
                el.setAttribute('style', originalStyle);
            });
        }
    }

    public static createPasswordPicker = (form: HTMLFormElement, loginFields: FillableLoginFormFields) => {
        for (const input of [...(loginFields.passwordFields ?? []), loginFields.emailField, loginFields.usernameField, loginFields.otpField]) {
            if (input) {
                PasswordPickerService.createFormIcon(input, form);
            }
        }
        // not sure what the initial idea was, but creating a picker icon for each input element is not a good idea
        /*for (let element of form.getElementsByTagName('input')) {
            PasswordPickerService.createFormIcon(element, form);
        }*/
    }

    public static onFormSubmittedCallback = (loginFields: FillableLoginFormFields) => {
        logger.debug("onFormSubmittedCallback", loginFields);
        void DoorhangerService.cacheFromFormSubmit(loginFields);
    }

    public static searchCredentialsForPicker = (searchInput: string): Promise<GetCredentialsListMessagingResponse> => {
        return sendMessage('getPartiallyDecryptedFilteredCredentialsList', {
            filterText: searchInput,
            filterType: GetCredentialsListMessagingFilterType.DEFAULT_SEARCH_FULL_TEXT_LABEL,
            getCachedIfPossible: true
        }).then(async (value) => {
            logger.debug('Found ' + value.decryptedPartialCredentialData.length + ' picker search results');
            return value;
        });
    }

    /** All vaults a new credential can be saved in, default vault first. */
    public static getSyncedVaults = async (): Promise<SelectableVault[]> => {
        try {
            return (await sendMessage('getSyncedVaults')).vaults;
        } catch (error) {
            logger.error('Error getting synced vaults:', error);
            return [];
        }
    }

    /**
     * @param vaultRef vault to save the credential in, defaults to the default vault
     */
    public static createCredentialFromPicker = (
        credentialData: Partial<DecryptedCredentialInterface>,
        vaultRef?: VaultRef
    ): Promise<CreateCredentialForPickerMessagingResponse> => {
        return sendMessage('createCredentialForPicker', {
            credentialData: credentialData,
            vaultRef
        }).then(async (value: CreateCredentialForPickerMessagingResponse) => {
            logger.debug('Credential creation result:', value);
            if (value.status) {
                await PasswordPickerService.loadCredentialsForPage();
            }
            return value;
        });
    }

    public static getFormDataFromCurrentPage = (): { label?: string, username?: string, email?: string, password?: string, url?: string } => {
        const pageUrl = window.location.href;
        const loginFieldsPerForm = LegacyFormManagerService.getLoginFieldsPerForm();

        let formData: { label?: string, username?: string, email?: string, password?: string, url?: string } = {
            url: pageUrl
        };

        if (loginFieldsPerForm.length > 0) {
            const loginFields = loginFieldsPerForm[0]; // Use first form found

            // Extract username
            if (loginFields.usernameField?.value) {
                formData.username = loginFields.usernameField.value;
            }

            // Extract email
            if (loginFields.emailField?.value) {
                formData.email = loginFields.emailField.value;
            }

            // Extract password
            if (loginFields.passwordFields && loginFields.passwordFields.length > 0) {
                formData.password = loginFields.passwordFields[0].value;
            }

            // Generate label from domain
            try {
                const urlObj = new URL(pageUrl);
                formData.label = urlObj.hostname;
            } catch {
                formData.label = pageUrl;
            }
        }

        return formData;
    }

    public static getPasswordGeneratorConfiguration = async (): Promise<PasswordGeneratorConfigurationInterface> => {
        try {
            const configResponse = await sendMessage('getPasswordGeneratorConfiguration');

            if (configResponse.status && configResponse.passwordGeneratorConfiguration) {
                return configResponse.passwordGeneratorConfiguration;
            }
        } catch (error) {
            logger.error('Error getting password generator configuration:', error);
        }

        // Return default configuration as fallback
        return PasswordGeneratorService.getDefaultConfig();
    }
}
