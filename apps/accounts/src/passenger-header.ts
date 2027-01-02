/**
 * Names the passenger a page was showing when it sent a write. The cookie says whose session it is by the time the write
 * arrives, and another tab may have changed that. In a file of its own, since the page and both Workers on the way read it.
 */
export const PASSENGER_HEADER = "x-open-gbr-passenger";
