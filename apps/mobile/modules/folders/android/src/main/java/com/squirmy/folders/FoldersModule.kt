package com.squirmy.folders

import android.net.Uri
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Lists regular files directly in a folder with their byte sizes on an I/O thread, keeping
 * launch-time cache and download scans off JavaScript.
 */
class FoldersModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SquirmyFolders")

    // The regular files directly in `directoryUri`, by name, with their sizes in bytes.
    // A folder that does not exist has none.
    AsyncFunction("fileSizes") Coroutine { directoryUri: String ->
      withContext(Dispatchers.IO) {
        val dir = resolveDirectory(directoryUri)
        val entries = dir?.takeIf { it.isDirectory }?.listFiles()
          ?: return@withContext emptyMap<String, Double>()
        val sizes = HashMap<String, Double>(entries.size)
        for (entry in entries) {
          if (entry.isFile) {
            sizes[entry.name] = entry.length().toDouble()
          }
        }
        sizes
      }
    }
  }

  private fun resolveDirectory(directoryUri: String): File? {
    if (directoryUri.isEmpty()) return null
    val uri = Uri.parse(directoryUri)
    val path = when (uri.scheme) {
      null -> directoryUri
      "file" -> uri.path
      else -> throw IllegalArgumentException("Expected a file URI: $directoryUri")
    }
    return path?.takeIf { it.isNotEmpty() }?.let(::File)
  }
}
