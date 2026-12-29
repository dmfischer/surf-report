import { useSyncExternalStore } from "react";

// True while the CSS media query matches, e.g. useMediaQuery("(max-width: 600px)"), and re-renders
// the component when that changes (rotating a phone, resizing a window).
//
// useSyncExternalStore is React's hook for reading a value that lives outside React (here, the
// browser's window size): `subscribe` tells React when to look again, `getSnapshot` reads the value.
// It's safer than useState + useEffect, which would render once with a wrong guess first.
export function useMediaQuery(query: string): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const list = window.matchMedia(query);
            list.addEventListener("change", onChange);
            return () => list.removeEventListener("change", onChange);
        },
        () => window.matchMedia(query).matches,
    );
}
