package craftcheck;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.core.NonNullList;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.inventory.TransientCraftingContainer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.RecipeType;

/**
 * Stands in for the Crafter block, which Minecraft 1.20.1 doesn't have: puts every grid of grids.tsv into a crafting
 * grid and writes what comes out to crafted.tsv, one "name, result, result..." line per grid.
 *
 * This is written with Mojang's names. servertest.py swaps in the names Forge or Fabric use at runtime (names.tsv).
 */
final class CraftCheck {
    static void run(MinecraftServer server) {
        List<String> out = new ArrayList<>();
        try {
            for (String line : Files.readAllLines(Path.of("grids.tsv"))) {
                String[] parts = line.split("\t");
                NonNullList<ItemStack> grid = NonNullList.withSize(9, ItemStack.EMPTY);
                for (int i = 1; i < parts.length; i++) {
                    String[] slot = parts[i].split("=");
                    grid.set(Integer.parseInt(slot[0]), new ItemStack(BuiltInRegistries.ITEM.get(new ResourceLocation(slot[1])), 1));
                }
                TransientCraftingContainer table = new TransientCraftingContainer(null, 3, 3, grid);
                StringBuilder results = new StringBuilder(parts[0]);
                // Every match counts, not just the first one: which one the game picks isn't defined
                for (CraftingRecipe recipe : server.getRecipeManager().getRecipesFor(RecipeType.CRAFTING, table, server.overworld())) {
                    ItemStack result = recipe.assemble(table, server.registryAccess());
                    results.append('\t').append(BuiltInRegistries.ITEM.getKey(result.getItem())).append('=').append(result.getCount());
                }
                out.add(results.toString());
            }
            out.add("done");
            Files.write(Path.of("crafted.tsv"), out);
        } catch (Exception e) {
            throw new RuntimeException("craftcheck failed", e);
        }
    }
}
