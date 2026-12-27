/**
 * The whole reading chain, for real: a profile browsing an article, the daemon
 * recording it through CDP, the scrub, the route, and a **second browser**
 * replaying it — a tablet with no session with the publisher at all.
 *
 * Every claim made about this path tonight that was inferred turned out wrong,
 * and every one that was measured held. *"It renders" needed a browser. "It
 * records" needed a real CDP client.* This is the measurement for the claim the
 * milestone is actually about, and it is a test rather than a script so it
 * stays true.
 *
 * Nothing here touches the owner's daemon or profiles: a test profile, a
 * fixture publisher on loopback, and browsers this file launches and closes.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { chromium, type Browser } from "playwright-core";
import { buildApp, closeServer, listenOn } from "../src/api/server.ts";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { fetchThroughProfile } from "../src/reading/fetch.ts";
import { baseConfig, yaml, TEST_HEADLESS, TEST_QUIET_FILE, refuseIfQuiet } from "./helpers.ts";

const DAEMON_PORT = 7962;
const CDP_PORT = 7928;
const PROFILE = "e2ereadprobe";
const TOKEN = "reading-e2e-xxxxn";

/**
 * A 64x64 gradient PNG, generated rather than pasted.
 *
 * **Real bytes, so a real decode either happens or does not** — and visibly
 * coloured, because a 1x1 transparent pixel stretched to 120 pixels renders as
 * an empty box, which is indistinguishable from a picture that failed to
 * arrive. The test asserted `naturalWidth > 0` and was right; **the screenshot
 * told a person the opposite.**
 */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000040000000400802000000250be689000026c849444154789c15d907e7fa5f1bc0f1fbe1fc254992244992244992b4f7deebb3f7defbd39024f93ecebbdf33382f8eebbc2fe77fff35fc40c30f36bc50c30b37dc48c38d369c58c38937ec44c34e36ac54c34a37cc4cc3cc368c5cc3c837f442432f36b452432b37d44a43ad36945a43a937e446436e35a44e43ea35c441431c358449439835f845835f35b84d83db35d843833d35984b83011b34dca0d106853728b241d20d926d107c83101bb8dcc0d506a63730b381da0dd46d207e03b935e047037e36a057037a37c04f03fc3680bf06f0bfff9a7ea0e9079b5ea8e9859b6ea4e9469b4eace9c49b76a269279b56aa69a59b66a669669b46ae69e49b7aa1a9179b5aa9a9959b6aa5a9569b4aada9d49b72a329b79a52a729f59ae2a0298e9ac2a429cc9afca2c9af9adca6c9ed9aeca1c99e9acca5c9804d1a6ed26893c29b14d924e926c93609be49884d5c6ee26a13d39b98d944ed26ea3611bf89dc9af0a3093f9bd0ab09bd9be0a7097e9bc05ff30768f981961f6c79a196176eb991961b6d39b196136fd989969d6c59a996956e999996996d19b996916fe985965e6c69a596566ea995965a6d29b596526fc98d96dc6a499d96d46b898396386a099396306bf18b16bf6a719b16b76bb187167b6a31971603b668b845a32d0a6f51648ba45b24db22f81621b670b985ab2d4c6f61660bb55ba8db42fc16726bc18f16fc6c41af16f46e819f16f86d017fad1fa0ed07da7eb0ed85da5eb8ed46da6eb4edc4da4ebc6d27da76b26da5da56ba6d66da66b66de4da46bead17da7ab1ad95da5ab9ad56da6ab5add4da4abd2d37da72ab2d75da52af2d0edae2a82d4cdac2accd2fdafcaacd6ddadcaecd1edaeca9cd5cda0cd8a6e1368db629bc4d916d926e936c9be0db84d8c6e536aeb631bd8d996dd46ea36e1bf1dbc8ad0d3fdaf0b30dbddad0bb0d7edae0b70dfcb57f808e1fe8f8c18e17ea78e18e1be9b8d18e13eb38f18e9de8d8c98e95ea58e98e99e998d98e91eb18f98e5ee8e8c58e56ea68e58e5ae9a8d58e52eb28f58edce8c8ad8ed4e948bd8e38e888a38e30e908b30ebfe8f0ab0eb7e970bb0e7be8b0a70e73e9306087863b34daa1f00e457648ba43b21d82ef106207973bb8dac1f40e667650bb83ba1dc4ef20b70efce8c0cf0ef4ea40ef0ef8e980df0ef0d7f901ba7ea0eb07bb5ea8eb85bb6ea4eb46bb4eacebc4bb76a26b27bb56aa6ba5bb66a66b66bb46ae6be4bb7aa1ab17bb5aa9ab95bb6aa5ab56bb4aadabd4bb72a32bb7ba52a72bf5bae2a02b8ebac2a42bccbafca2cbafbadca6cbedbaeca1cb9ebacca5cb805d1aeed26897c2bb14d925e92ec97609be4b885d5ceee26a17d3bb98d945ed2eea7611bf8bdcbaf0a30b3fbbd0ab0bbdbbe0a70b7ebbc05ff707e8f9819e1fec79a19e17eeb9919e1bed39b19e13efd9899e9dec59a99e95ee99999e99ed19b99e91efe9859e5eec69a59e56eea9959e5aed29b59e52efc98d9edcea499d9ed4eb89839e38ea09939e30ebf18b1ebfea719b1eb7ebb1871e7bea31971e03f668b847a33d0aef51648fa47b24db23f81e21f670b987ab3d4cef61660fb57ba8db43fc1e72ebc18f1efcec41af1ef4ee819f1ef8ed017fbd1fa0ef07fa7eb0ef85fa5eb8ef46fa6eb4efc4fa4ebc6f27fa76b26fa5fa56ba6f66fa66b66fe4fa46beaf17fa7ab1af95fa5ab9af56fa6ab5afd4fa4abd2f37fa72ab2f75fa52af2f0efae2a82f4cfac2accf2ffafcaacf6dfadcaecf1efaeca9cf5cfa0cd8a7e13e8df629bc4f917d92ee936c9fe0fb84d8c7e53eaef631bd8f997dd4eea36e1ff1fbc8ad0f3ffaf0b30fbdfad0bb0f7efae0b70ffcf57f80811f18f8c181171a78e1811b19b8d181131b38f1819d18d8c981951a58e981991998d981911b18f9815e18e8c581561a68e5815a19a8d581521b28f581dc18c8ad81d41948bd81381888a381301908b301bf18f0ab01b71970bb017b18b0a701731930e0808607343aa0f001450e487a40b203821f10e2009707b83ac0f401660e507b80ba03c41f20b701fc18c0cf01f41a40ef01f81980df01f037f801867e60e807875e68e885876e64e846874e6ce8c4877662682787566a68a5876666686687466e68e4877a61a817875a69a895876a65a856874a6da8d487726328b786526728f586e260288e86c26428cc86fc62c8af86dc66c8ed86ec61c89e86cc65c880431a1ed2e890c287143924e921c90e097e4888435c1ee2ea10d387983944ed21ea0e117f88dc86f063083f87d06b08bd87e067087e87c0dff00718f981911f1c79a191171eb991911b1d39b191131fd989919d1c59a991951e999991991d19b991911fe985915e1c69a591561ea995915a1d29b591521fc98d91dc1a499d91d41b898391381a099391301bf18b11bf1a719b11b71bb187117b1a319711038e687844a3230a1f51e488a447243b22f811218e707984ab234c1f61e608b547a83b42fc11721bc18f11fc1c41af11f41e819f11f81d017fa31f60ec07c67e70ec85c65e78ec46c66e74ecc4c64e7c6c27c676726ca5c6567a6c66c666766ce4c6467eac17c67a71ac95c65a79ac56c66a75acd4c64a7d2c37c6726b2c75c6526f2c0ec6e2682c4cc6c26ccc2fc6fc6acc6dc6dc6ecc1ec6ec69cc5cc60c38a6e1318d8e297c4c9163921e93ec98e0c78438c6e531ae8e317d8c9963d41ea3ee18f1c7c86d0c3fc6f0730cbdc6d07b0c7ec6e0770cfc8d7f80891f98f8c189179a78e1891b99b8d189139b38f1899d98d8c989959a58e989999998d989919b18f9895e98e8c589569a68e5895a99a8d589529b28f589dc98c8ad89d49948bd89389888a389309908b309bf98f0ab09b79970bb097b98b0a709739930e0848627343aa1f009454e487a42b213829f10e2049727b83ac1f409664e507b82ba13c49f20b709fc98c0cf09f49a40ef09f89980df09f037f901a67e60ea07a75e68ea85a76e64ea46a74e6ceac4a776626a27a7566a6aa5a766666a66a7466e6ae4a77a61aa17a75a69aa95a76a65aa56a74a6daad4a772632ab7a652672af5a6e2602a8ea6c2642acca6fc62caafa6dc66caeda6ec61ca9ea6cc65ca80531a9ed2e894c2a7143925e929c94e097e4a88535c9ee2ea14d3a7983945ed29ea4e117f8adca6f0630a3fa7d06b0abda7e0670a7ea7c0dff40798f981991f9c79a199179eb991991b9d39b199139fd989999d9c59a999959e999999999d19b999919fe985995e9c69a599569ea995995a9d29b599529fc98d99dc9a499d99d49b898399389a099399309bf18b19bf9a719b19b79bb187197b9a31971903ce687846a3330a9f51e48ca467243b23f81921ce707986ab334c9f61e60cb567a83b43fc19729bc18f19fc9c41af19f49e819f19f89d017fb31f60ee07e67e70ee85e65e78ee46e66e74eec4e64e7c6e27e676726ea5e6567a6e66e666766ee4e6467eae17e67a71ae95e65a79ae56e66a75aed4e64a7d2e37e6726b2e75e6526f2e0ee6e2682e4ce6c26cce2fe6fc6ace6de6dc6ece1ee6ec69ce5ce60c38a7e1398dce297c4e9173929e93ec9ce0e78438c7e539aece317d8e9973d49ea3ee1cf1e7c86d0e3fe6f0730ebde6d07b0e7ee6e0770efccd7f80851f58f8c185175a78e1851b59b8d185135b38f1859d58d8c985955a58e985995998d985915b18f9855e58e8c585565a68e5855a59a8d585525b28f585dc58c8ad85d45948bd85385888a385305908b305bf58f0ab05b75970bb057b58b0a705735930e082861734baa0f005452e487a41b20b825f10e2029717b8bac0f405662e507b81ba0bc45f20b705fc58c0cf05f45a40ef05f85980df05f0b7f801967e60e907975e68e985976e64e946974e6ce9c4977662692797566a69a5976666696697466e69e4977a61a917975a69a995976a65a956974a6da9d497726329b796526729f596e260298e96c26429cc96fc62c9af96dc66c9ed96ec61c99e96cc65c9804b1a5ed2e892c29714b924e925c92e097e49884b5c5ee2ea12d39798b944ed25ea2e117f89dc96f063093f97d06b09bd97e067097e97c0dff20758f981951f5c79a195175eb991951b5d39b195135fd989959d5c59a995955e999995995d19b995915fe985955e5c69a595565ea995955a5d29b595525fc98d95dc5a499d95d45b898395385a099395305bf18b15bf5a719b15b75bb187157b5a31971503ae687845a32b0a5f51e48aa45724bb22f81521ae707985ab2b4c5f61e60ab557a8bb42fc15725bc18f15fc5c41af15f45e819f15f85d017fab1f60ed07d67e70ed85d65e78ed46d66e74edc4d64e7c6d27d676726da5d6567a6d66d666766de4d6467ead17d67a71ad95d65a79ad56d66a75add4d64a7d2d37d6726b2d75d6526f2d0ed6e2682d4cd6c26ccd2fd6fc6acd6dd6dc6ecd1ed6ec69cd5cd60cb8a6e1358dae297c4d916b925e93ec9ae0d784b8c6e535aeae317d8d996bd45ea3ee1af1d7c86d0d3fd6f0730dbdd6d07b0d7ed6e0770dfcad7f808d1fd8f8c18d17da78e18d1bd9b8d18d13db38f18d9dd8d8c98d95da58e98d99d998d98d91db18f98d5ed8e8c58d56da68e58d5ad9a8d58d52db28f58ddcd8c8ad8dd4d948bd8d38d888a38d30d908b30dbfd8f0ab0db7d970bb0d7bd8b0a70d73d930e086863734baa1f00d456e487a43b21b82df10e2069737b8bac1f40d666e507b83ba1bc4df20b70dfcd8c0cf0df4da40ef0df8d980df0df0b7f901b67e60eb07b75e68eb85b76e64eb46b74e6cebc4b776626b27b7566a6ba5b766666b66b7466e6be4b77a61ab17b75a69ab95b76a65ab56b74a6dabd4b772632bb7b652672bf5b6e2602b8eb6c2642bccb6fc62cbafb6dc66cbedb6ec61cb9eb6cc65cb805b1aded2e896c2b714b925e92dc96e097e4b885b5cdee2ea16d3b798b945ed2dea6e117f8bdcb6f0630b3fb7d06b0bbdb7e0670b7eb7c0dff607d8f9819d1fdc79a19d17deb9919d1bdd39b19d13dfd9899d9ddc59a99d95de99999d99dd19b99d91dfe9859d5edc69a59d56dea9959d5add29b59d52dfc98d9ddcda499d9dd4db89839d38da09939d30dbf18b1dbfda719b1db7dbb1871d7bda31971d03ee687847a33b0adf51e48ea47724bb23f81d21ee707987ab3b4cdf61e60eb577a8bb43fc1d72dbc18f1dfcdc41af1df4de819f1df8dd017fbb1f60ef07f67e70ef85f65e78ef46f66e74efc4f64e7c6f27f676726fa5f6567a6f66f666766fe4f6467eaf17f67a71af95f65a79af56f66a75afd4f64a7d2f37f6726b2f75f6526f2f0ef6e2682f4cf6c26ccf2ff6fc6acf6df6dc6ecf1ef6ec69cf5cf60cb8a7e13d8dee297c4f917b92de93ec9ee0f784b8c7e53daeee317d8f997bd4dea3ee1ef1f7c86d0f3ff6f0730fbdf6d07b0f7ef6e0770ffced7f80831f38f8c183173a78e1831b39b8d183133b38f1839d38d8c983953a58e983993998d983913b18f9835e38e8c583563a68e5835a39a8d583523b28f583dc38c8ad83d43948bd83383888a383303908b303bf38f0ab03b73970bb037b38b0a703733930e081860f347aa0f003451e48fa40b207823f10e201970fb87ac0f403661e50fb80ba07c43f20b703fc38c0cf03f43a40ef03f83980df03f077f8018e7ee0e8078f5ee8e8858f6ee4e8468f4eece8c48f76e268278f56ea68a58f66e668668f46ee68e48f7ae1a8178f5ae9a8958f6ae5a8568f4aeda8d48f72e328b78e52e728f58ee2e0288e8ec2e428cc8efce2c8af8edce6c8ed8eece1c89e8ecce5c880471a3ed2e891c28f147924e923c91e09fe4888475c3ee2ea11d38f987944ed23ea1e11ff88dc8ef0e3083f8fd0eb08bd8fe0e7087e8fc0dff10738f981931f3c79a193173eb991931b3d39b193133fd989939d3c59a993953e999993993d19b993913fe985935e3c69a593563ea995935a3d29b593523fc98d93dc3a499d93d43b898393383a099393303bf18b13bf3a719b13b73bb187137b3a319713039e68f844a3270a3f51e489a44f247b22f813219e70f984ab274c3f61e609b54fa87b42fc13723bc18f13fc3c41af13f43e819f13f83d017fa71fe0ec07ce7ef0ec85ce5ef8ec46ce6ef4ecc4ce4efc6c27ce76f26ca5ce56fa6c66ce66f66ce4ce46feac17ce7af1ac95ce5af9ac56ce6af5acd4ce4afd2c37ce72eb2c75ce52ef2c0ecee2e82c4ccec2eccc2fcefceacc6dcedceecc1eceece9cc5cce0c78a6e1338d9e29fc4c9167923e93ec99e0cf8478c6e533ae9e31fd8c9967d43ea3ee19f1cfc8ed0c3fcef0f30cbdced0fb0c7ecee0f70cfc9d7f808b1fb8f8c18b17ba78e18b1bb9b8d18b13bb38f18b9db8d8c98b95ba58e98b99b998d98b91bb18f98b5eb8e8c58b56ba68e58b5ab9a8d58b52bb28f58bdcb8c8ad8bd4b948bd8b38b888a38b30b908b30bbfb8f0ab0bb7b970bb0b7bb8b0a70b73b930e085862f347aa1f00b455e48fa42b21782bf10e205972fb87ac1f40b665e50fb82ba17c4bf20b70bfcb8c0cf0bf4ba40ef0bf8b980df0bf077f901003f00f841c00b015e187023801b059c18e0c4013b01d849c04a01561a30338099058c1c60e401bd00e845402b015a19502b805a05941aa0d401b901c82d40ea00520f1007803802840920cc007e01f02b80db00dc0e600f007b02980bc080000d03340a50384091004903240b103c4088002e03b80a603a8099006a03a80b203e80dc00f801c04f007a01d01b003f00f805803fe00700fd00e807412f047a61d08d806e147462a01307ed046827412b055a69d0cc8066163472a09107f502a81741ad046a6550ad806a15546aa05207e50628b740a9034a3d501c80e2081426a03003f905c8af406e03723b903d80ec09642e200382340cd22848e1204582240d922c48f0202182b80ce22a88e9206682a80da22e88f8207203e107083f41e805426f10fc80e01704fec01f00f203901f84bc10e485213702b951c889414e1cb213909d84ac1464a52133039959c8c841461ed20b905e84b412a49521b502a95548a9414a1d921b90dc82a40e24f52071008923489840c20ce21710bf82b80dc4ed20f600b12788b9400c08d13044a31085431409913444b210c1438408e13284ab10a6439809a13684ba10e243c80d821f10fc84a01704bd21f003815f08f8837e00d80fc07e10f642b01786dd08ec466127063b71d84ec07612b652b09586cd0c6c666123071b79582fc07a11d64ab05686d50aac5661a5062b75586ec0720b963ab0d483c5012c8e6061020b33985fc0fc0ae63630b783d903cc9e60e60233204cc3308dc2140e53244cd230c9c2040f13228ccb30aec2980e63268cda30eac2880f2337187ec0f013865e30f486c10f0c7e61e00ffe01103f80f841c40b215e187123881b459c18e2c4113b81d849c44a21561a31338899458c1c62e411bd80e845442b215a19512b885a45941aa2d411b981c82d44ea20520f1107883842840922cc107e81f02b84db20dc0e610f087b42980bc280080d23348a50384291084923248b103c4288082e23b88a603a8299086a23a88b203e82dc10f881c04f047a21d01b013f08f845803fe40740fd00ea07512f847a61d48da06e147562a81347ed046a27512b855a69d4cca066163572a89147f502aa1751ad846a6554ada06a15556aa85247e5062ab750a9834a3d541ca0e2081526a83043f905caaf506e83723b943da0ec09652e2803a2348cd2284ae12845a2248d922c4af02821a2b88ce22a8ae92866a2a88da22e8af8287243e1070a3f51e885426f14fca0e01705fed01f00f303981fc4bc10e685313782b951cc89614e1cb313989dc4ac1466a53133839959ccc861461ed30b985ec4b412a69531b582a9554ca9614a1d931b98dcc2a40e26f530718089234c9860c20ce31718bfc2b80dc6ed30f680b1278cb9600c88d13046a31885631489913446b218c1638488e13286ab18a6639889a13686ba18e263c80d831f18fcc4a01706bd31f083815f0cf8c37e00dc0fe07e10f742b817c6dd08ee467127863b71dc4ee07612b752b895c6cd0c6e667123871b795c2fe07a11d74ab856c6d50aae5671a5862bf57f5f5b720b973ab8d4c3c5012e8e7061820b339c5fe0fc0ae73638b7c3d903ce9e70e68233204ec3388de2148e53244ed238c9e2048f13228ecb38aee2988e63268eda38eae2888f23371c7ee0f013875e38f4c6c10f0e7e71e00fff01083f40f841c20b115e987023841b259c18e1c4093b41d849c24a11569a30338499258c1c61e409bd40e845422b115a99502b845a25941aa1d409b941c82d42ea10528f1007843822840921ccfe6deabf5591db10dc8ef805dbaf18980bc180040d13344a50384191044913244b103c4188042e13b84a603a8199046a13a84b203e81dc08f841c04f027a11d09b003f04f825803fe20720fd00e907492f447a61d28d906e947462a41327ed046927492b455a69d2cc9066963472a49127f502a91749ad446a6552ad906a95546aa45227e50629b748a9434a3d521c90e2881426a43023f905c9af486e4372bfe6ff45e789642e2403fe1b3cbf9b4fe1244592244d922c49f0242192b84ce22a89e9246692a84da22e89f8247223e107093f49e845426f12fc90e09704fec81f80f203941fa4bc10e585293742b951ca89514e9cb213949da4ac1465a52933439959cac851469ed20b945ea4b412a59529b542a9554aa9514a9d921b94dca2a40e25f528714089234a9850c28ce21714bfa2b80dc5ed28f640b1278ab9500c48d13045a3148553d48f4053244b113c4588142e53b84a613a8599146a53a84b213e85dc28f841c14f0a7a51d09b023f14f8a5803fea07a0fd00ed07692f447b61da8dd06e947662b413a7ed046d27692b455b69daccd066963672b491a7f502ad1769ad446b655aadd06a95566ab452a7e5062db768a9434b3d5a1cd0e2881626b430a3f905cdaf686e43733b9a3dd0ec89662e3403d2344cd3284de1bfb3d3244d932c4df03421d2b84ce32a8de93466d2a84da32e8df83472a3e1070d3f69e845436f1afcd0e09706fee81f80f1038c1f64bc10e3851937c2b851c689314e9cb1138c9d64ac1463a51933c39859c6c831469ed10b8c5e64b412a39519b5c2a85546a9314a9d911b8cdc62a40e23f51871c08823469830c28ce1170cbf62b80dc3ed18f6c0b02786b9300cc8d03043a30c853314c9903443b20cc13384c8e03283ab0ca63398c9a03683ba0ce233c88d811f0cfc64a01703bd19f0c3805f06f8637e00d60fb07e90f542ac1766dd08eb465927c63a71d64eb07692b552ac9566cd0c6b665923c71a79562fb07a91d54aac5666d50aab5659a5c62a75566eb0728b953aacd463c5012b8e5861c20a33965fb0fc8ae5362cb763d903cb9e58e6c232204bc32c8db214cefe6e0f49b324cb123c4b882c2eb3b8ca623a8b992c6ab3a8cb223e8bdc58f8c1c24f167ab1d09b053f2cf865813ff607e0fc00e707392fc47961ce8d706e9473629c13e7ec046727392bc55969cecc70669633729c91e7f402a71739adc469654ead706a95536a9c52e7e40627b738a9c3493d4e1c70e28813269c30e3f805c7af386ec3713b8e3d70ec89632e1c037234ccd12847e11c457224cd912c47f01c2172b8cce12a87e91c6672a8cda12e87f81c72e3e007073f39e8c5416f0efc70e09703feb81f80f703bc1fe4bd10ef857937c2bb51de89f14e9cb713bc9de4ad146fa57933c39b59dec8f1469ed70bbc5ee4b512af9579b5c2ab555ea9f14a9d971bbcdce2a50e2ff57871c08b235e98f0c28ce7173cbfe2b90dcfed78f6c0b3279eb9f00cc8d3304fa33c85f314c993344fb23cc1f384c8e3328fab3ca6f398c9a3368fba3ce2f3c88d871f3cfce4a1170fbd79f0c3835f1ef8e37f00c10f087e50f042821716dc88e0460527263871c14e087652b052829516cc8c60660523271879412f087a51d04a825616d48aa05605a5262875416e08724b903a82d413c481208e0461220833815f08fc4ae03602b713d883c09e04e62230a040c3028d0a142e50a440d202c90a042f10a280cb02ae0a982e60a680da02ea0a882f2037017e08f053805e02f416c08f007e05e04ff801443f20fa41d10b895e587423a21b159d98e8c4453b21da49d14a89565a3433a299158d9c68e445bd20ea45512b895a59542ba25a15959aa8d445b921ca2d51ea88524f1407a23812858928cc447e21f22b91db88dc4e640f227b12998bc880220d8b34fa9b9a22458a242d92ac48f022218ab82ce2aa88e922668aa82da2ae88f8227213e187083f45e825426f11fc88e05704fec41f40f203921f94bc90e485253722b951c989494e5cb213929d94ac9464a52533239959c9c849465ed20b925e94b492a49525b522a95549a9494a5d921b92dc92a48e24f52471208923499848c24ce21712bf92b88dc4ed24f620b12789b9480c28d1b044a312854b142991b444b212c14b8428e1b284ab12a64b9829a1b684ba12e24bc84d821f12fc94a09704bd25f023815f09f8937e00d90fc87e50f642b21796dd88ec466527263b71d94ec87652b652b29596cd8c6c666523271b79592fc87a51d64ab25696d58aac5665a5262b75596ec8724b963ab2d493c5812c8e6461220b33995fc8fc4ae63632b793d983cc9e64e62233a04cc3328dcaffde2d52266999646582970951c6651957654c973153466d197565c497919b0c3f64f829432f197acbe04706bf32f027ff008a1f50fca0e285142facb811c58d2a4e4c71e28a9d50eca462a5142bad9819c5cc2a464e31f28a5e50f4a2a29514adaca81545ad2a4a4d51ea8adc50e496227514a9a78803451c29c24411660abf50f895c26d146ea7b007853d29cc4561408586151a55285ca14885a4159255085e21440597155c55305dc14c05b515d455105f416e0afc50e0a702bd14e8ad801f05fc2ac09ff203a87e40f583aa1752bdb0ea465437aa3a31d589ab7642b593aa9552adb46a665433ab1a39d5c8ab7a41d58baa5652b5b2aa5654b5aa2a3555a9ab7243955baad451a59e2a0e5471a40a135598a9fc42e5572ab751b99dca1e54f6a432179501551a566954fd970da44ad22ac9aa04af12a28acb2aaeaa98ae62a68ada2aeaaa88af2237157ea8f053855e2af456c18f0a7e55e04ffd01343fa0f941cd0b695e5873239a1bd59c98e6c4353ba1d949cd4a69565a33339a99d58c9c66e435bda0e9454d2b695a59532b9a5ad5949aa6d435b9a1c92d4dea68524f13079a38d2848926cc347ea1f12b8ddb68dc4e630f1a7bd2988bc6801a0d6b34aa51b846911a496b24ab11bc46881a2e6bb8aa61ba86991a6a6ba8ab21be86dc34f8a1c14f0d7a69d05b033f1af8d5803fed07d0fd80ee07752fa47b61dd8de86e547762ba13d7ed846e27752ba55b69ddcce866563772ba91d7f582ae1775ada46b655dade86a55576aba52d7e5862eb774a9a34b3d5d1ce8e2481726ba30d3f985ceaf746ea3733b9d3de8ec49672e3a03ea34acd3a84ee13a45ea24ad93ac4ef03a21eab8ace3aa8ee93a66eaa8ada3ae8ef83a72d3e1870e3f75e8a5436f1dfce8e05707fef41fc0f003861f34bc90e1850d3762b851c389194edcb013869d34ac9461a50d33639859c3c81946ded00b865e34b492a1950db562a85543a9194add901b86dc32a48e21f50c71608823439818c2cce01706bf32b88dc1ed0cf660b02783b9180c68d0b041a306851b146990b441b206c11b8468e0b281ab06a61b9869a0b681ba06e21bc8cd801f06fc34a09701bd0df063805f03f8337e00d30f987ed0f442a61736dd88e9464d27663a71d34e9876d2b452a69536cd8c69664d23671a79532f987ad1d44aa65636d58aa9564da5662a75536e9872cb943aa6d433c581298e4c61620a33935f98fccae43626b733d983c99e4ce66232a049c3bfda3429dca44893a44d923509de244413974d5c3531ddc44c13b54dd43511df446e26fc30e1a709bd4ce86d821f13fc9ac09ff903587ec0f2839617b2bcb0e5462c376a3931cb895b76c2b2939695b2acb465662c336b1939cbc85b7ac1d28b9656b2b4b2a5562cb56a29354ba95b72c3925b96d4b1a49e250e2c716409134b9859fcc2e25716b7b1b89dc51e2cf66431178b012d1ab668d4a2708b222d92b648d622788b102d5cb670d5c2740b332dd4b650d7427c0bb959f0c3829f16f4b2a0b7057e2cf06b017fd60f60fb01db0fda5ec8f6c2b61bb1dda8edc46c276edb09db4eda56cab6d2b699b1cdac6de46c236feb055b2fda5ac9d6cab65ab1d5aaadd46ca56ecb0d5b6ed952c7967ab638b0c5912d4c6c6166f30b9b5fd9dcc6e676367bb0d993cd5c6c06b469f817fb3685db146993b44db236c1db8468e3b28dab36a6db9869a3b68dba36e2dbc8cd861f36fcb4a1970dbd6df063835f1bf8b37f00c70f387ed0f1428e1776dc88e3461d27e63871c74e3876d2b1528e9576cc8c63661d23e71879472f387ad1d14a8e5676d48aa3561da5e62875476e3872cb913a8ed473c481238e1c61e20833875f38fccae1360eb773d883c39e1ce6e230a043c30e8d3a14ee50a443d20ec93a04ef10a283cb0eae3a98ee60a683da0eea3a88ef2037077e38f0d3815e0ef476c08f037e1de0cff9015c3fe0fa41d70bb95ed87523ae1b759d98ebc45d3be1da49d74ab956da3533ae99758d9c6be45dbde0ea45572bb95ad9552bae5a75959aabd45db9e1ca2d57eab852cf1507ae387285892bcc5c7ee1f22b97dbb8dcce650f2e7b72998bcb802e0dbbbf758bc25d8a7449da255997e05d427471d9c55517d35dcc7451db455d17f15de4e6c20f177ebad0cb85de2ef871c1af0bfcb93f80e7073c3fe87921cf0b7b6ec473a39e13f39cb867273c3be95929cf4a7b66c633b39e91f38cbca7173cbde869254f2b7b6ac553ab9e52f394ba27373cb9e5491d4fea79e2c013479e30f18499c72f3c7ee5711b8fdb79ecc1634f1e73f118d0a3618f463d0af728d223698f643d82f708d1c3650f573d4cf730d3436d0f753dc4f7909b073f3cf8e9412f0f7a7be0c703bf1ef0e7fd00be1ff0fda0ef857c2fecbb11df8dfa4ecc77e2be9df0eda46fa57c2bed9b19dfccfa46ce37f2be5ef0f5a2af957cadecab155fadfa4acd57eabedcf0e5962f757ca9e78b035f1cf9c2c417663ebff0f995cf6d7c6ee7b3079f3df9ccc567409f867d1af529dca7489fa47d92f509de27441f977d5cf531ddc74c1fb57dd4f511df476e3efcf0e1a70fbd7ce8ed831f1ffcfac09fff035cfdc0d50f5ebdd0d50b5fddc8d58d5e9dd8d5895fedc4d54e5eadd4d54a5fcdccd5cc5e8ddcd5c85ff5c2552f5eb5d2552b5fd5ca55ad5e95da55a95fe5c6556e5da5ce55ea5dc5c1551c5d85c955985df9c5955f5db9cd95db5dd9c3953d5d99cb9501af347ca5d12b855f29f24ad25792bd12fc9510afb87cc5d52ba65f31f38ada57d4bd22fe15b95de1c7157e5ea1d7157a5fc1cf15fc5e81bfeb0f70f303373f78f342372f7c732337377a736237277eb313373b79b352372b7d333337337b337237237fd30b37bd78d34a37ad7c532b37b57a536a37a57e931b37b975933a37a97713073771741326376176e317377e75e336376e77630f37f674632e3706bcd1f08d466f147ea3c81b49df48f646f03742bce1f20d576f987ec3cc1b6adf50f786f837e476831f37f879835e37e87d033f37f07b03fe6e3fc0dd0fdcfde0dd0bddbdf0dd8ddcdde8dd89dd9df8dd4edcede4dd4addadf4ddccdccdecddc8dd8dfc5d2fdcf5e25d2bddb5f25daddcd5ea5da9dd95fa5d6edce5d65deadca5de5d1cdcc5d15d98dc85d99d5fdcf9d59ddbdcb9dd9d3ddcd9d39db9dc19f04ec3771abd53f89d22ef247d27d93bc1df09f18ecb775cbd63fa1d33efa87d47dd3be2df91db1d7edce1e71d7adda1f71dfcdcc1ef1df8bb03ff07a6aa714bf4b995210000000049454e44ae426082",
  "hex",
);

const ARTICLE = `<!doctype html><html><head><meta charset="utf-8"><title>The Piece</title>
<style>
  body{font:17px/1.6 Georgia,serif;margin:0 auto;max-width:38rem;padding:2rem;color:#1a1a1a}
  h1{font-size:2rem;line-height:1.2;margin:0 0 .5rem}
  .byline{color:#777;font-size:.9rem;margin-bottom:1.5rem}
  figure{margin:1.5rem 0} figure img{width:100%;height:120px;background:#eee;object-fit:cover}
  figcaption{color:#777;font-size:.85rem;margin-top:.4rem}
</style></head><body>
<h1>What the mirror shows</h1>
<div class="byline">By the reading path &middot; M27</div>
<p>The first paragraph of an article the owner asked to read on their tablet,
rendered from a recording rather than from a screenshot.</p>
<figure><img src="/hero.png" alt="a photograph"><figcaption>A picture that must arrive through the item route.</figcaption></figure>
<p>A second paragraph, so there is something below the image and the layout has
to do some work.</p>
<figure><img src="/second.png" alt="another photograph"><figcaption>And a second one, fetched by id.</figcaption></figure>
<p>The last paragraph.</p>
</body></html>`;

const logger = pino({ level: process.env["E2E_LOG"] ?? "silent" });

let publisher: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let app: ReturnType<typeof buildApp>;
let servers: Awaited<ReturnType<typeof listenOn>> = [];
let tabletBrowser: Browser;
let configDir: string;
let session: string;
let wire: string;
const itemRequests: Array<{ url: string; cookie: string | null }> = [];

beforeAll(async () => {
  refuseIfQuiet();

  publisher = createServer((request, response) => {
    if ((request.url ?? "").endsWith(".png")) {
      return response.writeHead(200, { "content-type": "image/png" }).end(PNG);
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
  });
  await new Promise<void>((r) => publisher.listen(0, "127.0.0.1", () => r()));
  origin = `http://127.0.0.1:${(publisher.address() as AddressInfo).port}`;

  const doc = baseConfig() as Record<string, unknown>;
  (doc["daemon"] as Record<string, unknown>)["port"] = DAEMON_PORT;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const config = parseConfig(yaml(doc));

  const store = new Store(":memory:");
  const registry = new Registry({
    config,
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
    quietFile: TEST_QUIET_FILE,
  });

  supervisor = new ChromeSupervisor({
    profile: config.profiles[0]!,
    logger,
    windowIndex: 9,
    headless: TEST_HEADLESS,
  });
  registry.attach(supervisor);
  await supervisor.start();

  configDir = await mkdtemp(join(tmpdir(), "reading-e2e-"));
  const file = join(configDir, "profiles.yaml");
  await writeFile(file, yaml(doc));
  const configStore = new ConfigStore(file);
  await configStore.load();

  app = buildApp({
    logger,
    configStore,
    registry,
    token: TOKEN,
    version: "0.1.0",
    build: "e2e",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: DAEMON_PORT,
    /**
     * Wired exactly as `main.ts` does. **Not a convenience for the test** — a
     * fetcher that exists only here is the defect this file exists downstream
     * of, so it is the same three lines and a source assertion elsewhere keeps
     * them in step.
     */
    readingFetch: async (profile, url, targetId) => {
      const cdp = registry.supervisor(profile)?.cdp;
      if (!cdp || !targetId) return null;
      return fetchThroughProfile(cdp, url, targetId);
    },
  });
  /**
   * **Read off the request the item route receives, not assumed from the
   * `Set-Cookie` we sent.** The mirror is a sandboxed iframe with
   * `allow-same-origin`, so the browser *should* send a `Path`-scoped cookie on
   * its subresource loads — should. And `Secure` over loopback depends on Chrome
   * treating `127.0.0.1` as a secure context, which is a claim about Chrome.
   */
  app.addHook("onRequest", async (request) => {
    if (/^\/api\/reading\/[^/]+\/item\//.test(request.url)) {
      itemRequests.push({
        url: request.url,
        cookie: request.headers.cookie ?? null,
      });
    }
  });
  servers = await listenOn(app, ["127.0.0.1"], DAEMON_PORT);

  // The profile browses the article, as it would have on its own.
  const page = await supervisor.browser!.contexts()[0]!.newPage();
  await page.goto(`${origin}/article`, { waitUntil: "load" });

  tabletBrowser = await chromium.launch({ headless: true, channel: "chrome" });
}, 120_000);

afterAll(async () => {
  for (const server of servers) await closeServer(server).catch(() => undefined);
  await app?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await tabletBrowser?.close().catch(() => undefined);
  publisher?.close();
  if (configDir) await rm(configDir, { recursive: true, force: true }).catch(() => undefined);
}, 60_000);

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${DAEMON_PORT}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) },
  });

describe("reading a page the profile is already showing", () => {
  it("opens a session on the tab the profile is on, and records it", async () => {
    const opened = await api("/api/reading", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: PROFILE }),
    });
    expect(opened.status).toBe(200);
    const body = (await opened.json()) as { session: string; idle: boolean };
    expect(body.idle, "the profile is on an article, not the idle page").toBe(false);
    session = body.session;

    // The snapshot is taken on the recorder's first drain.
    await new Promise((r) => setTimeout(r, 1500));

    const events = (await (await api(`/api/reading/${session}/events`)).json()) as {
      events: unknown[];
      recording: boolean;
    };
    expect(events.recording).toBe(true);
    expect(events.events.length, "nothing was recorded").toBeGreaterThan(0);
    wire = JSON.stringify(events);

    // Closed before the next test opens its own on the same tab: whether two
    // recorders can share one page is a separate question, asked separately.
    await api(`/api/reading/${session}`, { method: "DELETE" });
  }, 60_000);

  /**
   * **The postcondition, on the bytes a tablet actually receives.** Not
   * `surviving()`, which mirrors the walker and has agreed with it while a
   * publisher address went past — the serialized payload, which no walker can
   * decline to visit.
   */
  it("serves no publisher address on the wire", () => {
    expect(wire, "the publisher's origin reached the tablet").not.toContain(origin);
    expect(wire, "and the assets are ours").toContain(`/api/reading/${session}/item/`);
  });

  /**
   * The whole point, in a **second browser** that has never spoken to the
   * publisher: the article, sandboxed, with its pictures fetched by id through
   * the profile that is signed in.
   */
  it("replays in another browser, sandboxed, with the pictures fetched by id", async () => {
    const tablet = await tabletBrowser.newPage({ viewport: { width: 820, height: 1000 } });
    await tablet.addInitScript(
      ([key, value]: [string, string]) => window.localStorage.setItem(key, value),
      ["onebrowser.token", TOKEN] as [string, string],
    );

    /**
     * **`?profile=` — the page opens its own session**, which is how the
     * owner reaches it and, more to the point here, **the only way the
     * tablet receives the cookie.** Opening the session with a `fetch` from the
     * test and then navigating to it leaves the browser with no credential for
     * the assets, which is a shape no real reader ever produces.
     */
    await tablet.goto(`http://127.0.0.1:${DAEMON_PORT}/ui/reading.html?profile=${PROFILE}`, {
      waitUntil: "networkidle",
    });
    await tablet.waitForTimeout(2_500);

    const shown = await tablet.evaluate(() => {
      const frame = document.querySelector("#reading-mirror iframe") as HTMLIFrameElement | null;
      const doc = frame?.contentDocument ?? null;
      const images = doc ? [...doc.querySelectorAll("img")] : [];
      return {
        sandbox: frame?.getAttribute("sandbox") ?? null,
        headline: doc?.querySelector("h1")?.textContent ?? null,
        paragraphs: doc?.querySelectorAll("p").length ?? 0,
        images: images.length,
        loaded: images.filter((image) => (image as HTMLImageElement).naturalWidth > 0).length,
        srcs: images.map((image) => image.getAttribute("src")),
        state: (document.getElementById("reading-state") as HTMLElement | null)?.textContent,
      };
    });

    if (process.env["E2E_SHOT"]) await tablet.screenshot({ path: process.env["E2E_SHOT"] });

    expect(shown.headline, `the article did not render; the page said "${shown.state}"`).toBe(
      "What the mirror shows",
    );
    expect(shown.paragraphs).toBeGreaterThanOrEqual(3);
    // Exactly, not "contains": `allow-same-origin allow-scripts` contains it.
    expect(shown.sandbox).toBe("allow-same-origin");
    expect(shown.images).toBe(2);
    for (const src of shown.srcs) {
      expect(src, "a picture still names the publisher").toContain("/api/reading/");
    }
    expect(shown.loaded, `pictures did not load; srcs were ${shown.srcs.join(", ")}`).toBe(2);

    /**
     * The measurement, not the design fact: a sandboxed iframe's subresource
     * loads **do** carry the `Path`-scoped cookie.
     */
    expect(itemRequests.length, "the item route was never asked").toBeGreaterThanOrEqual(2);
    for (const asked of itemRequests) {
      expect(asked.cookie, `no cookie on ${asked.url}`).toContain("onebrowser_reading=");
    }

    await tablet.close();
  }, 90_000);

  /**
   * **Layer one, end to end in a real browser.**
   *
   * This was written as *"DELETE closes the session"* and failed, because by
   * the time it ran the session was already gone — **the tablet closing fired
   * `pagehide`, the beacon arrived, and the daemon had let the recorder go.**
   * The test's premise was wrong and the mechanism was right.
   *
   * So it asserts the true thing instead, which is the stronger one: nobody
   * called anything, the page simply went away, and **the recorder attached to
   * the publisher's page stopped by itself.**
   */
  /**
   * **One recorder per tab, refused with a reason rather than silently empty.**
   *
   * rrweb tags the DOM nodes it has seen, so a second recorder on the same page
   * emits nothing usable — a session that reports `recording: true` and shows
   * an empty frame for ever. Measured, and now a 409 that says what to do.
   */
  it("refuses a second reader on a tab that is already being read", async () => {
    const first = await api("/api/reading", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: PROFILE }),
    });
    expect(first.status).toBe(200);
    const one = (await first.json()) as { session: string };

    const second = await api("/api/reading", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: PROFILE }),
    });
    expect(second.status, "a second reader got a session that would show nothing").toBe(409);
    expect((await second.json()).error).toBe("already_reading");

    await api(`/api/reading/${one.session}`, { method: "DELETE" });
  }, 60_000);

  it("the tablet going away closes the session by beacon, with nothing asked of anyone", async () => {
    /**
     * The session the *page* opened — not the one this file opened with a
     * `fetch`. The tablet closed, `pagehide` fired, the beacon arrived, and the
     * recorder attached to the publisher's page let go, with nobody calling
     * anything.
     */
    const opened = itemRequests[0]!.url.split("/")[3]!;
    const after = await api(`/api/reading/${opened}/events`);
    expect(after.status, "the session outlived the page that opened it").toBe(404);
  }, 30_000);
});
