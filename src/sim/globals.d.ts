// Available in Node >= 17 and all modern browsers; declared here because the sim is compiled
// without DOM typings (it must stay engine-agnostic for the multiplayer server).
declare function structuredClone<T>(value: T): T;
