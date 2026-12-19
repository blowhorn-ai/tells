// The statuses the Worker derives for the DNS resolver reading (src/dns-resolver.js). They live under public/
// because the check rows in the page read them too.
export const DNS_RESOLVER_STATUSES = Object.freeze(["same_address", "same_country", "public_resolver", "different_country"]);
