import { lazyReload } from "../../utils/lazyReload";
import { SheetFailed } from "../PageScreens/PageScreens";

// The sheet, loaded when first opened (#169): one for all its openers, so what one could not load is not asked for twice.
export default lazyReload(() => import("./RulesSheet"), SheetFailed);
