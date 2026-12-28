package craftcheck;

import net.minecraftforge.common.MinecraftForge;
import net.minecraftforge.event.server.ServerStartedEvent;
import net.minecraftforge.fml.common.Mod;

@Mod("craftcheck")
public class ForgeEntry {
    public ForgeEntry() {
        MinecraftForge.EVENT_BUS.addListener((ServerStartedEvent event) -> CraftCheck.run(event.getServer()));
    }
}
