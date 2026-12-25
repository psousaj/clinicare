// Desenhos próprios, em traço, sem imagem de terceiros. As coordenadas dos pontos gravados são relativas à caixa de cada
// desenho: mudar a caixa ou deslocar a figura tira do lugar os pontos já registrados.
import type { ReactNode } from 'react';
import type { ApplicationView } from './types';
import { views } from './views';

/** Metade direita da imagem, espelhada para a esquerda: os dois lados ficam iguais. Preenchimentos vêm em grupo próprio, antes das linhas, para a metade espelhada não cobrir a emenda. */
function Mirrored({ children }: { children: ReactNode }) {
  return <>{children}<g transform="translate(400 0) scale(-1 1)">{children}</g></>;
}

function FaceFront() {
  return (
    <>
      <Mirrored>
        <path className="amap-skin" d="M200 372 H272 C270 408 271 430 280 444 C294 464 340 474 380 500 H200 Z" />
        <path className="amap-line" d="M271 384 C270 414 272 432 280 444 C294 464 340 474 380 500" />
        <path className="amap-detail" d="M262 412 C252 444 232 474 212 492" />
        <path className="amap-skin amap-line" d="M326 226 C334 208 351 210 351 233 C351 256 343 268 340 284 C337 300 325 305 319 294 Z" />
        <path className="amap-detail" d="M332 230 C339 221 345 228 344 240 C343 254 335 260 334 276" />
      </Mirrored>
      <Mirrored>
        <path className="amap-skin" d="M200 40 C268 40 322 86 327 162 C329 194 329 220 326 246 C323 282 318 312 309 337 C300 361 264 396 237 412 C224 419 212 421 199 421 Z" />
      </Mirrored>
      <Mirrored>
        <path className="amap-hair" d="M199 40 C268 40 322 86 327 162 C328 184 329 204 328 222 C320 214 317 200 314 186 C311 172 303 166 297 152 C282 122 244 110 199 110 Z" />
      </Mirrored>
      <Mirrored>
        <path className="amap-line" d="M200 40 C268 40 322 86 327 162 C329 194 329 220 326 246 C323 282 318 312 309 337 C300 361 264 396 237 412 C224 419 212 421 200 421" />
        <path className="amap-brow" d="M227 205 C226 199 230 196 238 196 C253 194 266 191 279 193 C292 195 302 202 309 214 C299 205 288 200 277 200 C262 199 247 201 233 206 C229 207 227 207 227 205 Z" />
        <path className="amap-eye" d="M225 240 C232 227 242 221 253 221 C265 221 274 228 280 238 C271 247 262 250 252 250 C241 250 232 246 225 240 Z" />
        <path className="amap-iris" d="M244 224 A11.500 11.500 0 1 0 262 224 C256 221.500 250 221.500 244 224 Z" />
        <circle className="amap-pupil" cx="253" cy="233.500" r="4.400" />
        <path className="amap-line" d="M225 240 C232 227 242 221 253 221 C265 221 274 228 281 238" />
        <path className="amap-detail" d="M280 238 C271 247 262 250 252 250 C241 250 232 246 225 240" />
        <path className="amap-detail" d="M230 225 C237 214 246 210 256 210 C268 210 278 216 285 227" />
        <path className="amap-detail" d="M212 246 C214 258 212 270 214 282" />
        <path className="amap-detail" d="M206 202 C205 205 205 208 206 211" />
        <path className="amap-line" d="M219 292 C227 294 231 304 228 311 C226 317 220 318 216 315" />
        <path className="amap-line" d="M200 320 C206 320 209 317 214 314" />
        <path className="amap-detail" d="M206 325 C205 329 206 333 208 336" />
        <path className="amap-lip" d="M200 341 C204 337 209 335 214 336 C226 338 238 344 249 348 C239 362 221 371 200 371 Z" />
        <path className="amap-line" d="M200 351 C207 353 212 350 219 350 C231 350 241 350 251 347" />
        <path className="amap-detail" d="M200 341 C204 337 209 335 214 336 C226 338 238 344 249 348 C239 362 221 371 200 371" />
        <path className="amap-detail" d="M200 384 C208 384 215 386 220 389" />
      </Mirrored>
    </>
  );
}

const profileHead = 'M190 40 C248 40 298 68 317 116 C325 138 330 162 331 184 C332 198 327 206 323 217 C321 224 322 230 326 238 C334 256 346 275 356 290 C362 300 358 309 349 311 C341 312 335 312 332 316 C330 323 333 330 339 335 C344 340 341 346 331 349 C338 352 341 358 337 364 C333 370 325 373 324 381 C324 389 333 394 333 405 C332 418 316 424 299 423 C278 421 262 425 250 433';

/** Olhando para o lado direito do paciente, o nariz aponta para a direita da imagem. */
function FaceProfile() {
  return (
    <>
      <path className="amap-skin" d={`${profileHead} C240 442 240 472 250 500 H54 C84 474 98 442 102 392 C105 352 104 322 92 304 C66 276 45 236 46 180 C48 96 110 40 190 40 Z`} />
      <path className="amap-hair" d="M190 40 C248 40 298 68 317 116 C292 122 272 138 263 162 C256 184 250 196 226 202 C214 206 207 214 205 232 C204 244 198 250 190 250 L142 262 C132 282 118 300 94 307 C66 276 45 236 46 180 C48 96 110 40 190 40 Z" />
      <path className="amap-line" d={`${profileHead} C240 442 240 472 250 500`} />
      <path className="amap-line" d="M190 40 C110 40 48 96 46 180 C45 236 66 276 92 304 C104 322 105 352 102 392 C98 442 84 474 54 500" />
      <path className="amap-line" d="M176 306 C179 332 186 354 204 368 C224 384 262 402 292 414" />
      <path className="amap-detail" d="M186 372 C200 416 218 462 236 496" />
      <path className="amap-skin amap-line" d="M187 246 C190 217 172 205 156 211 C138 218 137 242 145 261 C151 276 155 287 160 299 C165 309 178 306 180 294 C181 286 182 279 184 272 C179 266 179 256 187 246 Z" />
      <path className="amap-detail" d="M178 232 C174 219 160 218 153 228 C147 240 153 256 159 270" />
      <path className="amap-detail" d="M161 240 C169 236 175 244 171 256 C167 266 168 274 173 280" />
      <path className="amap-brow" d="M323 206 C311 196 290 192 273 198 C264 202 260 207 257 213 C268 205 284 202 298 205 C309 207 316 212 321 213 Z" />
      <path className="amap-eye" d="M268 242 C277 231 291 225 303 226 C308 232 308 241 303 247 C290 251 278 248 268 242 Z" />
      <path className="amap-iris" d="M299 226.500 C295 231 295 242 299 248 L303 247 C308 241 308 232 303 226 Z" />
      <path className="amap-line" d="M265 243 C276 231 291 224 306 225" />
      <path className="amap-detail" d="M304 227 C308 233 308 241 303 247 C290 251 278 248 268 242" />
      <path className="amap-detail" d="M268 231 C279 219 293 215 307 218" />
      <path className="amap-line" d="M331 288 C321 288 316 299 321 308 C325 315 331 315 335 312" />
      <path className="amap-line" d="M337 310 C340 305 346 305 349 308" />
      <path className="amap-lip" d="M338 334 C324 336 310 345 299 353 C312 362 326 367 335 366 C341 360 340 353 331 349 C341 346 344 340 338 334 Z" />
      <path className="amap-line" d="M331 349 C320 347 310 349 298 354" />
      <path className="amap-detail" d="M338 334 C324 336 310 345 299 353 C312 362 326 367 335 366" />
    </>
  );
}

const bodyHalf = 'M200 24 C227 24 243 44 243 73 C243 98 233 119 222 131 C221 144 222 152 228 158 C240 168 264 172 284 179 C304 186 313 204 315 226 C318 256 327 284 336 312 C346 344 355 380 363 430 C373 438 385 450 389 466 C391 474 384 478 379 472 C376 467 372 464 369 462 C373 476 375 494 373 508 C371 516 364 516 362 509 C362 518 353 521 351 512 C349 519 341 518 341 509 C338 513 333 511 333 505 C331 486 333 460 341 438 C327 400 311 366 304 334 C298 304 291 276 280 246 C274 272 264 300 262 328 C260 352 266 376 272 398 C278 424 280 450 278 480 C275 540 264 594 259 638 C257 660 264 690 262 720 C259 764 248 800 245 830';
const footFront = 'C246 846 259 859 269 870 C276 880 264 885 247 885 C229 885 218 877 220 862 C221 850 222 838 221 826';
const footBack = 'C247 844 253 854 254 866 C254 880 224 881 219 868 C217 856 222 844 221 826';
const legInside = 'C217 790 211 752 212 716 C212 690 217 664 215 640 C211 580 207 520 203 464 C202 459 201 457 200 457';

function BodyFront() {
  return (
    <>
      <Mirrored>
        <path className="amap-skin" d={`${bodyHalf} ${footFront} ${legInside} L199 457 V24 Z`} />
      </Mirrored>
      <Mirrored>
        <path className="amap-hair" d="M199 24 C227 24 243 44 243 73 C240 66 238 60 234 54 C226 44 214 42 199 42 Z" />
      </Mirrored>
      <Mirrored>
        <path className="amap-line" d={`${bodyHalf} ${footFront} ${legInside}`} />
        <path className="amap-detail" d="M209 68 C215 65 222 65 227 69" />
        <path className="amap-detail" d="M210 77 C214 74 221 74 225 78 C220 80 214 80 210 77" />
        <path className="amap-detail" d="M200 100 C203 100 205 99 206 97 M200 114 C205 115 209 114 213 112" />
        <path className="amap-detail" d="M222 132 C216 146 210 160 205 172" />
        <path className="amap-detail" d="M207 180 C226 174 252 180 280 182" />
        <path className="amap-detail" d="M270 260 C254 274 230 277 210 267" />
        <path className="amap-detail" d="M200 190 V262 M200 286 V326" />
        <path className="amap-detail" d="M200 338 C204 338 205 346 200 348" />
        <path className="amap-detail" d="M268 402 C250 420 226 440 208 452" />
        <path className="amap-detail" d="M308 331 C317 326 327 323 335 323 M343 437 C349 434 356 431 362 430" />
        <path className="amap-detail" d="M362 509 C362 498 360 488 358 482 M351 512 C351 500 350 490 348 484 M341 509 C341 498 341 490 341 484" />
        <path className="amap-detail" d="M224 628 C228 618 246 618 250 628 C253 642 250 654 238 656 C226 654 221 642 224 628 Z" />
        <path className="amap-detail" d="M224 830 C226 826 230 826 231 829 M240 829 C241 825 244 825 245 829" />
        <path className="amap-detail" d="M222 874 C223 867 233 866 235 874 M238 875 C239 870 245 870 246 875 M249 875 C250 870 255 870 256 874 M259 874 C260 869 264 869 265 872" />
      </Mirrored>
    </>
  );
}

function BodyBack() {
  return (
    <>
      <Mirrored>
        <path className="amap-skin" d={`${bodyHalf} ${footBack} ${legInside} L199 457 V24 Z`} />
      </Mirrored>
      <Mirrored>
        <path className="amap-hair" d="M199 24 C227 24 243 44 243 73 C243 90 238 106 231 118 C222 124 212 126 199 126 Z" />
      </Mirrored>
      <Mirrored>
        <path className="amap-line" d={`${bodyHalf} ${footBack} ${legInside}`} />
        <path className="amap-detail" d="M200 160 V392" />
        <path className="amap-detail" d="M218 210 C216 230 220 252 233 270 C245 260 254 244 259 226 M219 212 C234 208 252 200 270 200" />
        <path className="amap-detail" d="M213 389 C216 385 221 385 224 389" />
        <path className="amap-line" d="M200 410 V457" />
        <path className="amap-detail" d="M203 464 C216 478 246 480 266 466" />
        <path className="amap-detail" d="M308 331 C317 326 327 323 335 323 M343 437 C349 434 356 431 362 430" />
        <path className="amap-detail" d="M362 509 C362 498 360 488 358 482 M351 512 C351 500 350 490 348 484 M341 509 C341 498 341 490 341 484" />
        <path className="amap-detail" d="M220 640 C230 646 246 646 256 640" />
        <path className="amap-detail" d="M236 690 C238 712 238 730 236 744" />
        <path className="amap-detail" d="M229 800 C230 820 229 834 227 846 M239 800 C238 820 239 834 242 846" />
      </Mirrored>
    </>
  );
}

/** Só o desenho, sem nome acessível: quem o usa descreve a vista e os pontos. */
export function ApplicationDrawing({ view, children, className }: { view: ApplicationView; children?: ReactNode; className?: string }) {
  const { width, height } = views[view].box;
  return (
    <svg className={className ? `amap-drawing ${className}` : 'amap-drawing'} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      {view === 'face_front' && <FaceFront />}
      {view === 'face_right' && <FaceProfile />}
      {view === 'face_left' && <g transform="translate(400 0) scale(-1 1)"><FaceProfile /></g>}
      {view === 'body_front' && <BodyFront />}
      {view === 'body_back' && <BodyBack />}
      {children}
    </svg>
  );
}
