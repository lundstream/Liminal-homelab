// Item 55: reference QR symbols for lib/qr.test.ts, made once on the workstation with an independent
// implementation, node-qrcode 1.5.4 (npm "qrcode", MIT), in byte mode at level M with the version and mask
// given here. It is not a dependency: the matrices are kept as data. Each row is hex, its bits padded on
// the right to a multiple of four, 1 = dark.
export interface QrReference { name: string; text: string; version: number; mask: number; rows: string[] }

export const QR_REFERENCES: QrReference[] = [
  {
    name: "v1 short", text: "TOTP 123", version: 1, mask: 2,
    rows: [
      'fe43f8', '823a08', 'bae2e8', 'babae8', 'bafae8', '82ca08',
      'feabf8', '00f800', 'be4be0', '5028c0', '831750', 'b1a1e0',
      '0a5170', '00fef0', 'fe0b30', '82de60', 'bac968', 'bac8a0',
      'bab520', '826120', 'fed510',
    ],
  },
  {
    name: "v2 mask 0", text: "https://example.com", version: 2, mask: 0,
    rows: [
      'fe7f3f8', '82bba08', 'ba31ae8', 'ba1b2e8', 'ba872e8', '820f208',
      'feaabf8', '001e800', 'aa6b890', '89a8208', 'c2241b8', '19a9c10',
      '4af8e58', '3dbce48', 'bbdab38', '540f890', '9e13fc0', '00d38d8',
      'fe65ad8', '82508c8', 'ba88fc8', 'ba1d1e0', 'ba9a888', '820ead0',
      'feb3f18',
    ],
  },
  {
    name: "v2 mask 1", text: "https://example.com", version: 2, mask: 1,
    rows: [
      'feaa3f8', '826ea08', 'bae4ae8', 'ba4e2e8', 'ba522e8', '82da208',
      'feaabf8', '004b800', 'a33e928', 'dcfd758', '97714e8', '4cfc940',
      '1fadb08', '68e9b18', 'ee8fe68', '015adc0', 'cb46f90', '0086888',
      'feb0a88', '8205898', 'ba5df98', 'ba484b0', 'bacfdd8', '825bf80',
      'fee6a48',
    ],
  },
  {
    name: "v2 mask 2", text: "https://example.com", version: 2, mask: 2,
    rows: [
      'fe1cbf8', '8227a08', 'bad22e8', 'ba872e8', 'bae4ae8', '8293208',
      'feaabf8', '0082800', 'be083e0', '4cb4510', 'fac7958', 'dcb5b08',
      '721b6b8', 'f8a0950', '83393d8', '9113f88', 'a6f0fa0', '00cf8c0',
      'fe06ab8', '82cc8d0', 'baebfa8', 'ba816f8', 'baf9068', '8212dc8',
      'fed07f8',
    ],
  },
  {
    name: "v2 mask 3", text: "https://example.com", version: 2, mask: 3,
    rows: [
      'fe9cbf8', '82fca08', 'ba3fae8', 'ba872e8', 'ba3fae8', '827ea08',
      'feaabf8', '00d9800', 'b765a58', '4cb4510', '4e1cf80', '05d8060',
      '721b6b8', '4c7bf88', '5a548b0', '9113f88', '122bff8', '00a28a8',
      'fe86ab8', '8297888', 'ba06fc0', 'ba816f8', 'baa26b0', '827f6a0',
      'fed07f8',
    ],
  },
  {
    name: "v2 mask 4", text: "https://example.com", version: 2, mask: 4,
    rows: [
      'fedbbf8', '8260a08', 'ba6aae8', 'babfae8', 'baa3ae8', '82d4208',
      'feaabf8', '00ba000', '8bcf7c8', '3d734d0', '76ff760', '508d530',
      '03dc778', '8967890', '0f01de0', '1d2b1b0', 'd737fe0', '0088880',
      'febea80', '82748e8', 'baacfe8', 'ba46738', 'ba41e50', '822a3f0',
      'fe97638',
    ],
  },
  {
    name: "v2 mask 5", text: "https://example.com", version: 2, mask: 5,
    rows: [
      'fe2a3f8', '82e6a08', 'bad22e8', 'bae4ae8', 'ba64ae8', '8252208',
      'feaabf8', '00c3800', '8288670', '7457df0', 'fac7958', 'ccf4b48',
      '1fadb08', 'e8e1910', '83393d8', 'a9f0768', 'a6f0fa0', '008e880',
      'fe30a88', '820d890', 'ba6bfa8', 'ba62e18', 'ba79068', '8253d88',
      'fee6a48',
    ],
  },
  {
    name: "v2 mask 6", text: "https://example.com", version: 2, mask: 6,
    rows: [
      'feaa3f8', '82e0a08', 'baf6ae8', 'ba64ae8', 'baf6ae8', '8262a08',
      'feaabf8', '0045800', '9faccb8', '7457df0', 'de55dc8', 'c0c4778',
      '1fadb08', '8967890', 'ca1daf8', 'a9f0768', '8262fb0', '00be8b0',
      'feb0a88', '828b890', 'bacff88', 'bae2e18', 'ba6b4f8', '82631b8',
      'fee6a48',
    ],
  },
  {
    name: "v2 mask 7", text: "https://example.com", version: 2, mask: 7,
    rows: [
      'fe7f3f8', '821f208', 'ba23ae8', 'ba1b2e8', 'ba23ae8', '829d208',
      'feaabf8', '003a000', '96f9d00', '89a8208', '8b00898', '3d3b880',
      '4af8e58', '7498768', '9f48fa8', '540f890', 'd737fe0', '00c18c8',
      'fe65ad8', '82f48e8', 'ba1afd8', 'ba9d1e0', 'ba3e1a8', '821ce40',
      'feb3f18',
    ],
  },
  {
    name: "v4", text: "otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP", version: 4, mask: 3,
    rows: [
      'fe9eff3f8', '82acab208', 'ba2158ae8', 'bae296ae8', 'ba4249ae8', '827032208',
      'feaaaabf8', '00b869000', 'b74256a58', '49a019768', '2ecac9a58', 'f51633a58',
      '8a392f440', '0930a7f10', 'f6efd4640', '49f2a6378', 'c393332b0', '54014bf88',
      'b301ccd30', 'd86b01d10', 'c2c2280b0', 'bcd72c468', '33d0cbcd8', '4148b1210',
      'aeb742fd0', '0097d68c0', 'fe861fac0', '82db078f0', 'ba5945fb8', 'ba9e7dd68',
      'baca0d260', '8227d8908', 'fecdf4180',
    ],
  },
  {
    name: "v7 otpauth", text: "otpauth://totp/Homelab:owner?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Homelab&algorithm=SHA1&digits=6&period=30", version: 7, mask: 3,
    rows: [
      'fea4f7524bf8', '82a6621ed208', 'ba57d7ec92e8', 'bacc7d441ae8', 'ba68aff9fae8', '821b18f48208',
      'feaaaaaaabf8', '009408cb7800', 'b73b8fdd5a58', '7d0ee346dc38', '6f0ca914a538', '65f9efe56b48',
      'ce226ea14d58', '68a5b1ec4750', '7ffd5b0a2cf0', 'fd29159dc370', 'ee648173f910', '1554171d6168',
      'e75663a324e0', 'b1d75c475b98', 'afdc5fbd4fd8', 'd8a318c398e8', '8a94ba82aad8', '589f28c2c8c0',
      '4ff75fc32fd0', '499c5271de40', '0b76fef244a0', 'b17f4d8f1270', '9a21c5f7f7f8', 'ad3f729dfdd8',
      '3a7009044430', 'e05c4f2f1808', '2b1ebf7848d8', '29353f078630', '0b86279f7e38', '794e49189448',
      '9ae15f850fb0', '00af28a0d8c0', 'feb1babc4a80', '82b3f89c88f8', 'ba6e6f938fe8', 'ba826cd46cc8',
      'babe35e97c70', '822a876cfb08', 'fef3c13816e0',
    ],
  },
  {
    name: "v8", text: "otpauth://totp/Homelab%20Patching:a-rather-long-account-name?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Homelab%20Patching&algorithm=SHA1&digits=6", version: 8, mask: 2,
    rows: [
      'fe73905b14bf8', '82696f25ffa08', 'baecc14a79ae8', 'bae891815d2e8', 'bad7c7eb042e8', '82f892306e208',
      'feaaaaaaaabf8', '009ca63ea6800', 'be14ebe77dbe0', 'ac66d3db1c700', 'c6d8e035ba438', 'ccee194c8de08',
      '06aca4c57d318', '3425784714710', 'cf828cf254818', 'f06d389ca64d0', '273fcbf73bb30', '31f671460d700',
      '5a3253f6b29c8', '3d14f44f2c580', 'a23ce38739d28', 'a10b57c205768', '7f914bfd72fd8', '58ef9e2c90880',
      'eaa99ea55caf8', '38ea922f548f0', 'afb477f473f98', 'e9f2d83882b58', '93fe64012b6a8', '217025f60d340',
      'e2b64b5788678', '31ff35aac5840', '2fe829557f938', '6027578619340', 'c624b1936b258', 'e5691bfb2ed18',
      '52e2e0c11f4e8', '2c8995db94c18', '46153bc47e698', '7014553aa0000', 'e2130be51ffa8', '00d06626958c0',
      'fe3376a1eaab8', '828e4622f5880', 'bab8dbe718f88', 'bad944334d9d8', 'bae493d138140', '82361ad1e4f08',
      'fe9008231b618',
    ],
  },
  {
    name: "v9", text: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH", version: 9, mask: 2,
    rows: [
      'fe334d7e1d63f8', '82533826e7f208', 'bab37378cc12e8', 'badfe813386ae8', 'badcc3fe94e2e8', '82fab88d8a6208',
      'feaaaaaaaaabf8', '00a99e8e578000', 'be5d1dfc2a33e0', '9dcebb921c3488', '8f18b0e4a8cbd0', '9c61f3ddd70150',
      'a23dd0707a6990', 'fd596d8cc47118', '228b81332aa540', '6cbbe2859b88c8', 'de15d9f55861b8', '45d1f78f84f030',
      '36dc6d654d0760', 'b5f911d962aa58', 'e2988c177c5b98', '38ca49878ce0f8', '6f4a6ff7667980', '95210cc08c74c0',
      'df8af1ff5c3fb8', '58f1c28f05f890', 'ead010ad8a5ac0', 'f8f1fa88178898', 'ffc024fb4e6ff8', '186f53338d7588',
      'bf88861d2c88b0', '542a3c43d70bd0', '1b0aa8863e0918', '59a64c535d6098', '3b7696572ea520', '3dc954039b9ad8',
      '9635c0431c0838', 'b9684ff69dfff0', '6ac28a8d4d0000', '1027fe7162ed40', 'c2474a113a2898', 'f032d57295ffe8',
      'dfe83e4d7869d0', '60d488008c7750', '1220d0f91a6fb8', '00932e8e1c6888', 'fe06fcab8a5aa0', '8281118811b880',
      'bab25dff086ff8', 'baf8e04684fc18', 'bababf112595f8', '824dd655911150', 'fe8f3d88584080',
    ],
  },
  {
    name: "v10", text: "The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps!!!", version: 10, mask: 1,
    rows: [
      'fe9a6cbbb3373f8', '822ddc2e6e21208', 'ba8b5a7346772e8', 'ba6a299511152e8', 'ba793cfeea252e8', '82a708e33bb6208',
      'feaaaaaaaaaabf8', '006eace3ce9a000', 'a30e0f3ed989128', 'c42705445cd11c8', 'd6fa31b9d85dcf8', '347bca4e88cad58',
      '32f23198eeaa6c8', '5004d19444d5430', '834a4139dcd5da8', '04e80d889ce8080', '46971148e9db2d8', '891eb768dc1d408',
      '530fffec8550928', '3cd8f8cec8fd5c0', 'ce510d5bac8b280', '5d167d4cc449058', '1e7175b9dd9c5e8', '34542e0d8a9c4c8',
      '22a4724eeccf6d0', 'cd39f544d4dc468', 'bfee40ff4985fc8', 'f8d57223fab9880', '9a8d256a8e8ead8', 'b8cabc6341858e8',
      '1fa0cebe1cddf88', 'fc5fc492eca9a58', '0e50bcb79ca9940', '11926a03cc54b10', 'e6ddf8af85cde60', '30e668138f8d3c0',
      '1f38c9728ceb158', 'bdc2792389dce28', '7e7f0fe24c5d348', '28c5ad03eec9bc0', 'ba90d766b98f318', '4d79403145c4538',
      '620608829159be8', 'b473673abd8bb50', '5e475366cacf758', '75bf4d104ccc008', 'a7ba4b8b95dcaf8', 'f99c99d6b989750',
      '02d7627eeefdfb0', '00a8fd2315d58c8', 'fec27b6ac448a88', '824b1ca3ce9b880', 'ba3a97bec989fc8', 'ba4ad9ba5cd12c0',
      'ba937f6fc85cff8', '823a6d8488ca540', 'febe643ceecbd48',
    ],
  },
];
