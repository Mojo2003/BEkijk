package be.bekijk.tv

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/** Schermvullende speler voor een rechtstreekse stream. Terug sluit de speler. */
class PlayerActivity : ComponentActivity() {
    private lateinit var playerView: PlayerView
    private var player: ExoPlayer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        playerView = PlayerView(this).apply {
            keepScreenOn = true
            useController = false
        }
        setContentView(playerView)
    }

    override fun onStart() {
        super.onStart()
        val urls = intent.getStringArrayListExtra(EXTRA_URLS).orEmpty()
        if (urls.isEmpty()) return finish()
        var index = 0
        player = ExoPlayer.Builder(this).build().also { exo ->
            playerView.player = exo
            exo.addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) {
                    // Speelt deze link niet, probeer dan de reservelink.
                    if (index < urls.lastIndex) {
                        index += 1
                        exo.setMediaItem(MediaItem.fromUri(urls[index]))
                        exo.prepare()
                        return
                    }
                    Toast.makeText(
                        this@PlayerActivity,
                        "Stream niet beschikbaar (${error.errorCodeName})",
                        Toast.LENGTH_LONG
                    ).show()
                    finish()
                }
            })
            exo.setMediaItem(MediaItem.fromUri(urls[index]))
            exo.playWhenReady = true
            exo.prepare()
        }
    }

    override fun onStop() {
        playerView.player = null
        player?.release()
        player = null
        super.onStop()
    }

    companion object {
        private const val EXTRA_URLS = "streamUrls"

        fun intent(context: Context, urls: List<String>): Intent =
            Intent(context, PlayerActivity::class.java)
                .putStringArrayListExtra(EXTRA_URLS, ArrayList(urls))
    }
}
