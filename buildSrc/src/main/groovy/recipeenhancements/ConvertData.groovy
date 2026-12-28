package recipeenhancements

import groovy.json.JsonOutput
import groovy.json.JsonSlurper
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

import javax.inject.Inject

/**
 * Copies data folders, rewriting recipes and tags for older Minecraft versions.
 *
 * The files under src/ are written for Minecraft 26.x. What's different in older versions:
 *   1.21.1  ingredients are objects ({"item": "..."} or {"tag": "..."}) instead of strings
 *   1.20.1  the same, and: results are {"item": "..."} (cooking results a plain string) instead of {"id": "..."},
 *           and the folders are called recipes and tags/items instead of recipe and tags/item
 */
@CacheableTask
abstract class ConvertData extends DefaultTask {
    static final List<String> FORMATS = ['1.20.1', '1.21.1', '26']

    /** One of FORMATS. */
    @Input
    abstract Property<String> getDataFormat()

    /** The folders to copy, each with a data/ folder in it. */
    @InputFiles
    @PathSensitive(PathSensitivity.RELATIVE)
    abstract ConfigurableFileCollection getSources()

    @OutputDirectory
    abstract DirectoryProperty getOutput()

    @Inject
    abstract FileSystemOperations getFiles()

    @TaskAction
    void convert() {
        def format = dataFormat.get()
        if (!(format in FORMATS)) {
            throw new GradleException("Unknown data format '${format}'. Pick one of: ${FORMATS.join(', ')}")
        }
        files.delete { it.delete(output) }
        sources.asFileTree.visit { file ->
            if (file.directory) {
                return
            }
            def path = file.relativePath.pathString
            def target = output.file(targetPath(path, format)).get().asFile
            target.parentFile.mkdirs()
            if (path.startsWith('data/') && path.endsWith('.json')) {
                def json = new JsonSlurper().parse(file.file, 'UTF-8')
                if (path ==~ $/data/[^/]+/recipe/.*/$) {
                    json = convertRecipe(json as Map, format)
                }
                target.setText(JsonOutput.prettyPrint(JsonOutput.toJson(json)) + '\n', 'UTF-8')
            } else {
                target.bytes = file.file.bytes
            }
        }
    }

    static String targetPath(String path, String format) {
        if (format != '1.20.1') {
            return path
        }
        return path.replaceFirst($/^(data/[^/]+)/recipe//$, '$1/recipes/').replaceFirst($/^(data/[^/]+)/tags/item//$, '$1/tags/items/')
    }

    static Map convertRecipe(Map recipe, String format) {
        if (format == '26') {
            return recipe
        }
        def out = new LinkedHashMap(recipe)
        if (out.key) {
            out.key = out.key.collectEntries { symbol, item -> [symbol, ingredient(item)] }
        }
        if (out.ingredients) {
            out.ingredients = out.ingredients.collect { ingredient(it) }
        }
        if (out.ingredient) {
            out.ingredient = ingredient(out.ingredient)
        }
        if (format == '1.20.1') {
            def result = new LinkedHashMap(out.result as Map)
            def id = result.remove('id')
            out.result = out.type in ['minecraft:crafting_shaped', 'minecraft:crafting_shapeless'] ? [item: id] + result : id
        }
        return out
    }

    static Object ingredient(Object value) {
        if (value instanceof List) {
            return value.collect { ingredient(it) }
        }
        def id = value as String
        return id.startsWith('#') ? [tag: id.substring(1)] : [item: id]
    }
}
