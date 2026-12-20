import tlds from '~/../public/tlds.json';

export class ParserService {
    /**
     * Normalizes the given url according to the ignore* options.
     *
     * Returns an empty string for an empty or non-string input.
     * @throws TypeError if the input is a non-empty string, that is not a parseable URL
     */
    public static processURL = (inputUrl: unknown, ignoreProtocol: boolean, ignoreSubdomain: boolean, ignorePath: boolean, ignorePort: boolean): string => {
        if (typeof inputUrl !== 'string' || inputUrl === "") {
            return "";
        }

        const { hostname, pathname, port, protocol } = ParserService.parseUrl(inputUrl);

        if (!hostname) {
            return inputUrl;
        }

        let baseHost = null;
        if (ParserService.isIpAddress(hostname)) {
            baseHost = hostname;
        } else {
            const tld = ParserService.parseHost(hostname);
            if (tld) {
                baseHost = tld.domain;
            }
        }

        let returnURL = "";
        if (!ignoreProtocol) {
            returnURL += protocol + "//";
        }

        if (!ignoreSubdomain) {
            returnURL += hostname;
        } else {
            returnURL += baseHost;  //return the hostname and the tld of the website if ignoreSubdomain is true
        }

        if (ignorePort) {
            if (port) {
                returnURL = returnURL.replace(':' + port, '');
            }
        } else if (port) {
            returnURL += ':' + port;
        }

        if (!ignorePath && pathname) {
            returnURL += pathname;
        }
        if (returnURL.slice(-1) === "/") {
            returnURL = returnURL.slice(0, -1);
        }
        return returnURL;
    }

    /**
     * Whether the hostname of a parsed URL is an IP address, which has no subdomain to ignore.
     * The URL parser already normalizes IPv4 hosts (like 0x7f.1 or 3232235786) to 4 decimal parts and wraps IPv6 hosts in brackets.
     */
    private static isIpAddress = (hostname: string): boolean => {
        if (hostname.startsWith("[") && hostname.endsWith("]")) {
            return true;
        }
        const parts = hostname.split(".");
        return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
    }

    public static parseUrl = (url: string | URL) => {
        if (typeof url === "string") {
            url = new URL(url);
        }
        const { hostname, pathname, port, protocol } = url as URL;

        return {
            hostname,
            port: port ? parseInt(port) : undefined,
            protocol,
            pathname: pathname
        };
    };

    /**
     * Splits the hostname into its public suffix (tld), registrable domain and subdomain (sub),
     * according to the public suffix list algorithm (https://publicsuffix.org/list/):
     * the longest matching rule wins, wildcard rules (*.ck) match any single label,
     * exception rules (!www.ck) take priority, and a hostname without any matching rule has a 1st level public suffix.
     */
    public static parseHost = (hostname: string) => {
        /** global: tlds */
        if (typeof tlds === "undefined") {
            throw new Error('No TLDs!');
        }

        const parts = hostname.split(".");
        let tld_level = 1;  // implicit "*" rule: an unknown tld is always 1st level

        for (let level = 1; level <= parts.length; level++) {
            const candidate = parts.slice(-level).join(".");
            if (ParserService.nameIsInTlds("!" + candidate)) {
                // the public suffix of an exception rule is the rule without its leftmost label
                tld_level = level - 1;
                break;
            }
            const matchesWildcard = level > 1 && ParserService.nameIsInTlds("*." + parts.slice(-(level - 1)).join("."));
            if (matchesWildcard || ParserService.nameIsInTlds(candidate)) {
                tld_level = level;
            }
        }

        if (parts.length <= tld_level) {
            return {
                tld: null,
                domain: hostname
            };
        } else {
            return {
                tld: parts.slice(-tld_level).join('.'),
                domain: parts.slice(-tld_level - 1).join('.'),
                sub: parts.slice(0, (-tld_level - 1)).join('.'),
            };
        }
    }

    // lazily built, since the url matching looks up several rules per hostname label of every credential url
    private static icannRules?: Set<string>;
    private static privateRules?: Set<string>;

    public static nameIsInTlds = (name: string, allowPrivate = true): boolean => {
        ParserService.icannRules ??= new Set(tlds.icann);
        ParserService.privateRules ??= new Set(tlds.private);
        if (allowPrivate) {
            return ParserService.icannRules.has(name) || ParserService.privateRules.has(name);
        }
        return ParserService.icannRules.has(name);
    }
}
