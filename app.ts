/**
 * Homey app entry point. Delegates to {@link WhatWattApp} so shared logic stays under `lib/`.
 */
import WhatWattApp from './lib/WhatWattApp';

module.exports = class App extends WhatWattApp {};
