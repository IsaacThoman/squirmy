package com.squirmy.audio

import expo.modules.kotlin.events.BasicEventListener
import expo.modules.kotlin.events.EventName
import expo.modules.kotlin.functions.BaseAsyncFunctionComponent
import expo.modules.kotlin.functions.CustomQueue
import expo.modules.kotlin.functions.FunctionQueue
import expo.modules.kotlin.functions.Queues
import java.lang.reflect.Modifier
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioEngineModuleTest {
  private fun queueOf(component: BaseAsyncFunctionComponent): FunctionQueue {
    val field = BaseAsyncFunctionComponent::class.java.getDeclaredField("queue")
    field.isAccessible = true
    return field.get(component) as FunctionQueue
  }

  private class ManualDispatcher : CoroutineDispatcher() {
    val pending = ArrayDeque<Runnable>()

    override fun dispatch(context: CoroutineContext, block: Runnable) {
      pending.addLast(block)
    }

    fun drain() {
      while (pending.isNotEmpty()) pending.removeFirst().run()
    }
  }

  @Test fun nowPlayingMetadataCommandsShareTheSynchronousMainQueueAndCancelOnDestroy() {
    val dispatcher = ManualDispatcher()
    val scope = CoroutineScope(SupervisorJob() + dispatcher)
    val module = AudioEngineModule(scope)
    val definition = module.definition()

    assertEquals(Queues.MAIN, queueOf(definition.asyncFunctions.getValue("start")))
    for (name in listOf("setNowPlayingItem", "setNowPlayingFavorite", "clearNowPlaying")) {
      val queue = queueOf(definition.asyncFunctions.getValue(name))
      assertEquals("$name must run on the module's synchronous main queue", CustomQueue(scope), queue)
    }

    var ranAfterDestroy = false
    val queued = scope.launch { ranAfterDestroy = true }
    assertTrue(scope.isActive)

    val onDestroy = definition.eventListeners[EventName.MODULE_DESTROY] as? BasicEventListener
    assertNotNull(onDestroy)
    onDestroy!!.call()

    assertFalse(scope.isActive)
    assertTrue(queued.isCancelled)
    dispatcher.drain()
    assertFalse(ranAfterDestroy)
  }

  @Test fun exposesPublicNoArgConstructorForExpoRegistration() {
    val ctor = AudioEngineModule::class.java.getDeclaredConstructor()
    assertTrue(Modifier.isPublic(ctor.modifiers))
  }
}
