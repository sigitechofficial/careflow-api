/** A web address for a log or audit entry: the query can hold names, dates of birth or reasons (SET-1). */
export const withoutQuery = (url: string | undefined): string | undefined => url?.split(/[?#]/)[0];
