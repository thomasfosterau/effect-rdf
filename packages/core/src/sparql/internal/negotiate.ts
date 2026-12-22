import * as Effect from 'effect/Effect';
import type * as Serialization from '../../Serialization.ts';
import * as ProtocolErrors from '../ProtocolErrors.ts';
import * as ServerFormats from '../ServerFormats.ts';

/** The serializer an `Accept` header asks for, or a `406 Not Acceptable`. */
export const serializerFor = (
  formats: Serialization.Formats['Service'],
  accept?: string,
): Effect.Effect<Serialization.Serializer, ProtocolErrors.ProtocolError> =>
  Effect.mapError(Effect.fromOption(ServerFormats.negotiateSerializer(formats, accept)), () =>
    ProtocolErrors.notAcceptable(accept ?? '', ServerFormats.serializerMediaTypes(formats)),
  );
