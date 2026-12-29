import { readLook } from "@/lib/look";
import { ClassicHome } from "./classic/ClassicHome";
import { Home } from "./Home";

export default async function Page() {
  return (await readLook()) === "classic" ? <ClassicHome /> : <Home />;
}
